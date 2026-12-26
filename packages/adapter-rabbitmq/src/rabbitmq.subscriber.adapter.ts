/**
 * RabbitMQ Subscriber Adapter
 *
 * Implements IMQSubscriberAdapter for RabbitMQ using amqplib.
 * Supports dynamic topic subscription via subscribe()/unsubscribe().
 */

import type { Channel, ChannelModel, ConsumeMessage, Options } from "amqplib";
import type { Codec, IMQSubscriberAdapter } from "testurio";
import { createError, withLimit } from "testurio/internal";
import { CLOSE_LIMIT, endOf } from "./rabbitmq.connection";
import { KEY_HEADER, type RabbitMQMessage, type RabbitMQMessageMetadata } from "./rabbitmq.types";

/** With `autoAck: false` a message is rejected when it returns false or a promise of it */
type MessageHandler = (topic: string, message: RabbitMQMessage, subscriptions?: readonly string[] | "all") => unknown;

/** Lists and tables, such as `x-death`, as JSON */
function headerText(value: unknown): string {
	if (Buffer.isBuffer(value)) return value.toString();
	return typeof value === "object" ? JSON.stringify(value) : String(value);
}

const EXCHANGE_HINT = "set exchange in the options of RabbitMQAdapter.";

/**
 * RabbitMQ subscriber adapter implementation.
 *
 * Wraps amqplib Channel to implement the IMQSubscriberAdapter interface.
 * With an exchange the subscriber has a queue of its own, and topics are bound to it via
 * subscribe()/unsubscribe(). Without one a topic is the name of a queue that it consumes.
 */
export class RabbitMQSubscriberAdapter implements IMQSubscriberAdapter<RabbitMQMessage, undefined> {
	readonly id: string;
	private _isConnected = false;
	private channel: Channel | null = null;
	private isClosing = false;
	private messageHandler?: MessageHandler;
	private errorHandler?: (error: Error) => void;
	private disconnectHandler?: () => void;
	/** Consumers by their queue */
	private readonly consumers = new Map<string, string>();
	private queueName: string;
	/** Messages whose hooks have not ended */
	private readonly deliveries = new Set<Promise<void>>();
	private subscribedTopics: Set<string> = new Set();

	constructor(
		private readonly connection: ChannelModel,
		private readonly codec: Codec,
		private readonly exchange: string = "",
		private readonly exchangeType: "direct" | "fanout" | "topic" | "headers" = "topic",
		private readonly durable: boolean = true,
		private readonly prefetch: number = 1,
		private readonly autoAck: boolean = true,
		private readonly queueOptions?: Options.AssertQueue,
		/** Queues that subscribers of the same adapter consume without an exchange */
		private readonly usedQueues: Set<string> = new Set()
	) {
		this.id = `rabbitmq-sub-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
		this.queueName = `testurio-${this.id}`;
	}

	get isConnected(): boolean {
		return this._isConnected;
	}

	/**
	 * Create channel, declare exchange/queue, and start consuming.
	 */
	async connect(): Promise<void> {
		const channel = await this.connection.createChannel();
		this.channel = channel;
		channel.on("error", (error: Error) => {
			if (!this.isClosing) this.errorHandler?.(error);
		});
		channel.on("close", () => {
			this._isConnected = false;
			this.channel = null;
			this.releaseQueues();
			if (!this.isClosing) this.disconnectHandler?.();
		});
		await channel.prefetch(this.prefetch);

		if (this.exchange) {
			await channel.assertExchange(this.exchange, this.exchangeType, {
				durable: this.durable,
			});
			await channel.assertQueue(this.queueName, {
				exclusive: true,
				autoDelete: true,
				...this.queueOptions,
			});
			await this.consume(channel, this.queueName);
		}
		this._isConnected = true;
	}

	private async consume(channel: Channel, queue: string): Promise<void> {
		const onMessage = (message: ConsumeMessage | null) => {
			if (message) this.receive(channel, message, this.exchange ? undefined : queue);
			// The broker has ended the consumer, usually because somebody has deleted the queue
			else this.errorHandler?.(new Error(`the queue "${queue}" was deleted`));
		};
		const { consumerTag } = await channel.consume(queue, onMessage, { noAck: this.autoAck });
		this.consumers.set(queue, consumerTag);
	}

	/**
	 * Subscribe to a topic or batch of topics (routing keys, or queues without an exchange) dynamically.
	 */
	async subscribe(topic: string | string[]): Promise<void> {
		const inputTopics = Array.isArray(topic) ? topic : [topic];
		for (const t of inputTopics) {
			if (this.subscribedTopics.has(t)) continue;
			const { channel } = this;
			if (!channel) throw createError("ERR_SUBSCRIBE", { topics: [t], reason: "the connection was lost" });
			// Known before the first message
			this.subscribedTopics.add(t);
			try {
				if (this.exchange) await channel.bindQueue(this.queueName, this.exchange, t);
				else await this.consumeTopic(channel, t);
			} catch (error) {
				this.subscribedTopics.delete(t);
				throw error;
			}
		}
	}

	private async consumeTopic(channel: Channel, topic: string): Promise<void> {
		const refuse = (reason: string) => createError("ERR_SUBSCRIBE", { topics: [topic], reason, hint: EXCHANGE_HINT });
		if (topic.split(".").some((word) => word === "*" || word === "#")) {
			throw refuse("a pattern needs an exchange, without one a topic is the name of a queue");
		}
		const taken = "another consumer has its queue, which gives each message to one of them only";
		if (this.usedQueues.has(topic)) throw refuse(taken);
		this.usedQueues.add(topic);
		try {
			const consumers = await this.countConsumers(topic);
			if (consumers) throw refuse(taken);
			if (consumers === undefined) {
				// RabbitMQ 4.4 refuses one that is neither durable nor exclusive
				await channel.assertQueue(topic, { durable: true, autoDelete: true, ...this.queueOptions });
			}
			await this.consume(channel, topic);
		} catch (error) {
			this.usedQueues.delete(topic);
			throw error;
		}
	}

	/** undefined when there is no such queue. The broker closes the channel then, so it needs its own. */
	private async countConsumers(queue: string): Promise<number | undefined> {
		const channel = await this.connection.createChannel();
		let isOpen = true;
		channel.on("error", () => {});
		channel.on("close", () => {
			isOpen = false;
		});
		try {
			return (await channel.checkQueue(queue)).consumerCount;
		} catch (error) {
			if (Object(error).code === 404) return undefined;
			throw error;
		} finally {
			if (isOpen) await endOf(channel);
		}
	}

	private releaseQueues(): void {
		if (!this.exchange) for (const queue of this.consumers.keys()) this.usedQueues.delete(queue);
		this.consumers.clear();
	}

	/**
	 * Unsubscribe from a topic or batch (routing keys, or queues without an exchange).
	 */
	async unsubscribe(topic: string | string[]): Promise<void> {
		const inputTopics = Array.isArray(topic) ? topic : [topic];
		for (const t of inputTopics) {
			if (!this.subscribedTopics.has(t)) continue;
			if (this.exchange) await this.channel?.unbindQueue(this.queueName, this.exchange, t);
			else {
				const consumerTag = this.consumers.get(t);
				if (consumerTag) await this.channel?.cancel(consumerTag);
				this.consumers.delete(t);
				this.usedQueues.delete(t);
			}
			this.subscribedTopics.delete(t);
		}
	}

	/**
	 * Get currently subscribed topics.
	 */
	getSubscribedTopics(): string[] {
		return Array.from(this.subscribedTopics);
	}

	/**
	 * R1 / R6 (task 034): return the **concrete** routing key the message arrived
	 * on, for use as the codec dispatch key. MUST be the broker-delivered routing
	 * key (`msg.fields.routingKey`), NEVER one of `subscriptionsFor(routingKey)`, the
	 * matched subscription pattern, or any AMQP wildcard string like `"orders.*"`.
	 *
	 * Audit handle: grep `keyForCodec` to verify the codec dispatch key is the
	 * concrete broker key.
	 */
	private keyForCodec(msg: ConsumeMessage): string {
		return msg.fields.routingKey;
	}

	/** @param queue - The queue it came from, when there is no exchange */
	private receive(channel: Channel, msg: ConsumeMessage, queue?: string): void {
		// Nobody waits for it any more. With autoAck: false the broker keeps it for the next consumer.
		if (this.isClosing) return;
		const delivery = this.handle(channel, msg, queue).finally(() => this.deliveries.delete(delivery));
		this.deliveries.add(delivery);
	}

	private async handle(channel: Channel, msg: ConsumeMessage, queue: string | undefined): Promise<void> {
		const isAccepted = await this.deliver(msg, queue);
		// Nobody has seen the message: the broker gives it to the next consumer
		if (this.autoAck || isAccepted === undefined) return;
		try {
			if (isAccepted) channel.ack(msg);
			else channel.nack(msg, false, false);
		} catch {
			// The channel has ended, and with it the delivery
		}
	}

	/**
	 * Tells whether the message could be read and its hooks have run without an error. undefined when the
	 * subscriber was closed before the message was decoded.
	 */
	private async deliver(msg: ConsumeMessage, queue: string | undefined): Promise<boolean | undefined> {
		if (!this.messageHandler) return true;

		try {
			// Decode headers
			const headers: Record<string, string> = {};
			for (const [key, value] of Object.entries(msg.properties.headers ?? {})) {
				if (value !== undefined && value !== null) headers[key] = headerText(value);
			}
			const { [KEY_HEADER]: key, ...userHeaders } = headers;

			// Decode payload — pass raw Buffer to the codec; wire-format normalization
			// (text vs binary) is the codec's responsibility, not the adapter's.
			// R1 (task 034): pass the CONCRETE routing key (via `keyForCodec`) as
			// the codec dispatch key — NEVER a subscription pattern or AMQP wildcard.
			const decodedPayload = await this.codec.decode(msg.content, this.keyForCodec(msg));
			if (this.isClosing) return undefined;

			const { routingKey } = msg.fields;
			const timestamp: number | undefined = msg.properties.timestamp;
			// Without an exchange the queue is the topic
			const topic = queue ?? routingKey;
			const subscriptions = queue === undefined ? this.subscriptionsFor(routingKey) : undefined;

			// Build RabbitMQ-specific metadata
			const metadata: RabbitMQMessageMetadata = {
				consumerTag: msg.fields.consumerTag,
				deliveryTag: msg.fields.deliveryTag,
				redelivered: msg.fields.redelivered,
				exchange: msg.fields.exchange,
				routingKey: routingKey,
				subscriptionPattern: (subscriptions !== "all" && subscriptions?.[0]) || topic,
				properties: {
					contentType: msg.properties.contentType,
					contentEncoding: msg.properties.contentEncoding,
					correlationId: msg.properties.correlationId,
					replyTo: msg.properties.replyTo,
					expiration: msg.properties.expiration,
					messageId: msg.properties.messageId,
					timestamp,
					type: msg.properties.type,
					userId: msg.properties.userId,
					appId: msg.properties.appId,
					priority: msg.properties.priority,
					headers: msg.properties.headers ?? {},
				},
			};

			const queueMessage: RabbitMQMessage = {
				topic,
				payload: decodedPayload,
				key,
				headers: Object.keys(userHeaders).length > 0 ? userHeaders : undefined,
				// AMQP counts in seconds
				timestamp: timestamp === undefined ? undefined : timestamp * 1000,
				metadata,
			};

			return (await this.messageHandler(topic, queueMessage, subscriptions)) !== false;
		} catch (error) {
			if (this.isClosing) return undefined;
			this.errorHandler?.(error instanceof Error ? error : new Error(String(error)));
			return false;
		}
	}

	/**
	 * Subscribed names that a message with this routing key belongs to.
	 *
	 * Only a topic exchange knows wildcards: `*` for exactly one word, `#` for none or more. A fanout and
	 * a headers exchange ignore the routing key, so every name gets every message.
	 */
	private subscriptionsFor(routingKey: string): string[] | "all" {
		if (this.exchangeType === "fanout" || this.exchangeType === "headers") return "all";
		const hasPatterns = this.exchangeType === "topic";
		return this.getSubscribedTopics().filter((name) =>
			hasPatterns ? this.matchesPattern(name, routingKey) : name === routingKey
		);
	}

	/**
	 * Check if a routing key matches a RabbitMQ topic pattern.
	 */
	private matchesPattern(pattern: string, routingKey: string): boolean {
		// Direct match (also handles non-wildcard patterns)
		if (pattern === routingKey) return true;

		// For patterns without wildcards, no match
		if (!pattern.includes("*") && !pattern.includes("#")) {
			return false;
		}

		const patternParts = pattern.split(".");
		// For the broker an empty key has no words
		const routingParts = routingKey === "" ? [] : routingKey.split(".");

		return this.matchParts(patternParts, 0, routingParts, 0);
	}

	/**
	 * Recursively match pattern parts against routing key parts.
	 */
	private matchParts(patternParts: string[], patternIdx: number, routingParts: string[], routingIdx: number): boolean {
		// Both exhausted - success
		if (patternIdx === patternParts.length && routingIdx === routingParts.length) {
			return true;
		}

		// Pattern exhausted but routing key has more parts - fail
		if (patternIdx === patternParts.length) {
			return false;
		}

		const patternPart = patternParts[patternIdx];

		if (patternPart === "#") {
			// # can match zero or more words
			// Try matching zero words (skip #)
			if (this.matchParts(patternParts, patternIdx + 1, routingParts, routingIdx)) {
				return true;
			}
			// Try matching one or more words
			if (routingIdx < routingParts.length) {
				return this.matchParts(patternParts, patternIdx, routingParts, routingIdx + 1);
			}
			return false;
		}

		// Routing key exhausted but pattern has more parts
		if (routingIdx === routingParts.length) {
			// Only valid if remaining pattern parts are all #
			for (let i = patternIdx; i < patternParts.length; i++) {
				if (patternParts[i] !== "#") return false;
			}
			return true;
		}

		if (patternPart === "*") {
			// * matches exactly one word
			return this.matchParts(patternParts, patternIdx + 1, routingParts, routingIdx + 1);
		}

		// Literal match required
		if (patternPart === routingParts[routingIdx]) {
			return this.matchParts(patternParts, patternIdx + 1, routingParts, routingIdx + 1);
		}

		return false;
	}

	onMessage(handler: MessageHandler): void {
		this.messageHandler = handler;
	}

	onError(handler: (error: Error) => void): void {
		this.errorHandler = handler;
	}

	onDisconnect(handler: () => void): void {
		this.disconnectHandler = handler;
	}

	async close(): Promise<void> {
		this.isClosing = true;
		this._isConnected = false;
		this.subscribedTopics.clear();
		const { channel } = this;
		if (!channel) return;
		// Messages that have been handled are acknowledged first
		await withLimit(Promise.all(this.deliveries), CLOSE_LIMIT, () => new Error("still handled")).catch(() => {});
		if (this.channel) await endOf(channel);
		this.channel = null;
		this.releaseQueues();
	}
}
