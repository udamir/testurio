/**
 * RabbitMQ Publisher Adapter
 *
 * Implements IMQPublisherAdapter for RabbitMQ using amqplib.
 */

import { randomUUID } from "node:crypto";
import type { ChannelModel, ConfirmChannel, Options } from "amqplib";
import type { Codec, IMQPublisherAdapter, PublishResult } from "testurio";
import {
	checkBatch,
	checkPublishOptions,
	checkText,
	createError,
	describeEntries,
	driverText,
	givenHeaders,
	headersOf,
	invalidOption,
	isSecretField,
	MAX_DURATION,
	type OptionCheck,
	type OptionRules,
	patience,
	wholeNumber,
	withLimit,
} from "testurio/internal";
import { endOf } from "./rabbitmq.connection";
import { KEY_HEADER, type RabbitMQBatchMessage, type RabbitMQPublishOptions } from "./rabbitmq.types";

/** How long the broker may take to confirm a message (ms) */
const CONFIRM_LIMIT = 10_000;

const ADAPTER = "RabbitMQAdapter";
/** AMQP writes the length of a property, a routing key and the name of a header into one byte */
const MAX_BYTES = 255;
/** AMQP has no smaller number for a header. Large ones become a double. */
const MIN_NUMBER = -(2 ** 63);

const isLong = (text: string) => Buffer.byteLength(text) > MAX_BYTES;

const checkShortText: OptionCheck = (owner, path, value) => {
	checkText(owner, path, value);
	if (isLong(String(value))) throw invalidOption(owner, path, `a text of at most ${MAX_BYTES} bytes`, value);
};

const checkHeaderValues = headersOf("string", "number", "boolean");
const checkHeaders: OptionCheck = (owner, path, headers) => {
	checkHeaderValues(owner, path, headers);
	const given: object = Object(headers);
	for (const [name, value] of Object.entries(given)) {
		if (isLong(name)) {
			throw invalidOption(owner, `${path}.${name.slice(0, 20)}...`, `a name of at most ${MAX_BYTES} bytes`, name);
		}
		if (typeof value === "number" && value < MIN_NUMBER) {
			const shown = isSecretField(given, name) ? "***" : value;
			throw invalidOption(owner, `${path}.${name}`, "a number not below -2^63", shown);
		}
	}
};

const RULES: OptionRules = {
	key: checkText,
	headers: checkHeaders,
	routingKey: checkShortText,
	contentType: checkShortText,
	contentEncoding: checkShortText,
	correlationId: checkShortText,
	replyTo: checkShortText,
	expiration: wholeNumber(MAX_DURATION, "milliseconds"),
	messageId: checkShortText,
	type: checkShortText,
	appId: checkShortText,
	priority: wholeNumber(255),
};

interface EncodedMessage {
	routingKey: string;
	content: Buffer;
	properties: Options.Publish & { messageId: string };
}

interface OpenChannel {
	channel: ConfirmChannel;
	/** Ids of unconfirmed messages that no queue got */
	returned: Set<string>;
	/** Why the broker has closed the channel */
	refusal?: Error;
	/** Later messages get a new channel. What was sent before is still confirmed on this one. */
	giveUp: () => void;
}

/**
 * RabbitMQ publisher adapter implementation.
 *
 * Wraps amqplib Channel to implement the IMQPublisherAdapter interface.
 * Without an exchange a message goes to the queue with the name of the topic.
 */
export class RabbitMQPublisherAdapter implements IMQPublisherAdapter<RabbitMQPublishOptions, RabbitMQBatchMessage> {
	private isClosed = false;
	/** Why the connection has ended */
	private lost?: Error;
	/** The broker closes a channel when it refuses a message. The next message gets a new one. */
	private opening?: Promise<OpenChannel>;
	private isOpen = false;
	private errorHandler?: (error: Error) => void;

	constructor(
		private readonly connection: ChannelModel,
		private readonly codec: Codec,
		private readonly exchange: string = "",
		private readonly exchangeType: "direct" | "fanout" | "topic" | "headers" = "topic",
		private readonly durable: boolean = true
	) {}

	get isConnected(): boolean {
		return this.isOpen;
	}

	/**
	 * Create channel and declare exchange.
	 */
	async connect(): Promise<void> {
		this.connection.on("close", (cause?: Error) => {
			if (this.isClosed) return;
			this.lost = new Error(`the connection was lost${cause ? `: ${driverText(cause)}` : ""}`, { cause });
			this.errorHandler?.(this.lost);
		});
		await this.openChannel();
	}

	onError(handler: (error: Error) => void): void {
		this.errorHandler = handler;
	}

	private openChannel(): Promise<OpenChannel> {
		if (this.opening) return this.opening;
		const opening = this.createChannel(() => {
			if (this.opening !== opening) return;
			this.opening = undefined;
			this.isOpen = false;
		});
		this.opening = opening;
		return opening;
	}

	private async createChannel(onEnd: () => void): Promise<OpenChannel> {
		try {
			const channel = await this.connection.createConfirmChannel();
			const open: OpenChannel = { channel, returned: new Set(), giveUp: onEnd };
			channel.on("error", (error: Error) => {
				open.refusal = error;
			});
			channel.on("close", onEnd);
			channel.on("return", ({ properties }: { properties: { messageId?: unknown } }) => {
				open.returned.add(String(properties.messageId));
			});
			// Declare exchange if not using default
			if (this.exchange) {
				await channel.assertExchange(this.exchange, this.exchangeType, { durable: this.durable });
			}
			this.isOpen = true;
			return open;
		} catch (error) {
			onEnd();
			throw this.lost ?? error;
		}
	}

	async publish<T = unknown>(topic: string, payload: T, options?: RabbitMQPublishOptions): Promise<PublishResult> {
		checkPublishOptions(ADAPTER, options, RULES);
		const isRouted = await this.send(await this.encode(topic, payload, options));
		// The broker does not tell how many queues got it
		return isRouted ? {} : { receivers: 0 };
	}

	async publishBatch<T = unknown>(topic: string, messages: RabbitMQBatchMessage<T>[]): Promise<PublishResult> {
		checkBatch(ADAPTER, messages, RULES);
		// None is sent when one of them cannot be encoded
		const encoded = await Promise.all(messages.map(({ payload, ...options }) => this.encode(topic, payload, options)));
		const outcomes = await Promise.allSettled(encoded.map((message) => this.send(message)));
		const failed = [...outcomes.entries()].flatMap(([index, outcome]) =>
			outcome.status === "rejected" ? [{ index, cause: outcome.reason }] : []
		);
		if (failed.length > 0) {
			const [{ cause }] = failed;
			const indexes = failed.map(({ index }) => index);
			const entries = describeEntries(indexes, messages.length);
			throw createError("ERR_PUBLISH", { topic, reason: driverText(cause), entries }, { cause });
		}
		const isRouted = outcomes.some((outcome) => outcome.status === "fulfilled" && outcome.value);
		return isRouted ? {} : { receivers: 0 };
	}

	private async encode(
		topic: string,
		payload: unknown,
		{ key, headers, routingKey = topic, messageId = randomUUID(), ...properties }: RabbitMQPublishOptions = {}
	): Promise<EncodedMessage> {
		if (isLong(routingKey)) {
			const reason = `the name has ${Buffer.byteLength(routingKey)} bytes, RabbitMQ allows ${MAX_BYTES}`;
			throw createError("ERR_PUBLISH", { topic, reason });
		}
		return {
			routingKey,
			content: Buffer.from(await this.codec.encode(payload, routingKey)),
			properties: {
				...properties,
				headers: { ...givenHeaders(headers), ...(key !== undefined && { [KEY_HEADER]: key }) },
				messageId,
				// The broker sends it back when no queue gets it, before it confirms it
				mandatory: true,
				persistent: true,
				// AMQP counts in seconds
				timestamp: Math.floor(Date.now() / 1000),
			},
		};
	}

	/** Resolves when the broker has the message, and tells whether a queue got it */
	private send(message: EncodedMessage): Promise<boolean> {
		const late = () => new Error(`the broker did not answer within ${CONFIRM_LIMIT} ms`);
		return withLimit(this.sendAndConfirm(message), patience(CONFIRM_LIMIT), late);
	}

	private async sendAndConfirm({ routingKey, content, properties }: EncodedMessage): Promise<boolean> {
		if (this.isClosed) throw new Error("the publisher is closed");
		if (this.lost) throw this.lost;
		const opening = this.openChannel();
		const open = await opening;
		// Another message has given it up in the meantime
		if (this.opening !== opening) return this.sendAndConfirm({ routingKey, content, properties });

		try {
			await new Promise<void>((resolve, reject) => {
				try {
					open.channel.publish(this.exchange, routingKey, content, properties, (error) =>
						error ? reject(error) : resolve()
					);
				} catch (error) {
					// amqplib waits for a confirmation already, and would give it that of the next message
					open.giveUp();
					throw error;
				}
			});
			return !open.returned.has(properties.messageId);
		} catch (error) {
			// amqplib only says "channel closed"
			throw this.lost ?? open.refusal ?? error;
		} finally {
			open.returned.delete(properties.messageId);
		}
	}

	async close(): Promise<void> {
		this.isClosed = true;
		const open = await this.opening?.catch(() => undefined);
		if (open && this.isOpen) await endOf(open.channel);
		this.isOpen = false;
	}
}
