/**
 * Kafka Publisher Adapter
 *
 * Implements IMQPublisherAdapter for Kafka using KafkaJS.
 */

import type { Message, Producer } from "kafkajs";
import type { Codec, IMQPublisherAdapter } from "testurio";
import {
	checkBatch,
	checkPublishOptions,
	checkText,
	createError,
	describeEntries,
	givenHeaders,
	headersOf,
	type OptionRules,
	wholeNumber,
} from "testurio/internal";
import { MissingPartitionError } from "./kafka.partitioner";
import type { KafkaBatchMessage, KafkaPublishOptions } from "./kafka.types";
import { untilReady } from "./util";

const ADAPTER = "KafkaAdapter";
const RULES: OptionRules = {
	key: checkText,
	headers: headersOf("string"),
	partition: wholeNumber(2 ** 31 - 1),
	timestamp: wholeNumber(Number.MAX_SAFE_INTEGER, "milliseconds"),
};

/**
 * Convert codec output to Kafka-compatible Buffer or string.
 */
function toKafkaValue(value: string | Uint8Array): Buffer | string {
	if (typeof value === "string") {
		return value;
	}
	return Buffer.from(value);
}

/**
 * Kafka publisher adapter implementation.
 *
 * Wraps KafkaJS Producer to implement the IMQPublisherAdapter interface.
 */
export class KafkaPublisherAdapter implements IMQPublisherAdapter<KafkaPublishOptions, KafkaBatchMessage> {
	private _isConnected = false;

	constructor(
		private readonly producer: Producer,
		private readonly codec: Codec,
		private readonly onClose: () => void
	) {}

	get isConnected(): boolean {
		return this._isConnected;
	}

	/**
	 * Connect the producer to Kafka brokers.
	 */
	async connect(): Promise<void> {
		await this.producer.connect();
		this._isConnected = true;
	}

	async publish<T = unknown>(topic: string, payload: T, options?: KafkaPublishOptions): Promise<void> {
		checkPublishOptions(ADAPTER, options, RULES);
		this.checkOpen(topic);
		await this.send(topic, [await this.encode(topic, { ...options, payload })]);
	}

	async publishBatch<T = unknown>(topic: string, messages: KafkaBatchMessage<T>[]): Promise<void> {
		checkBatch(ADAPTER, messages, RULES);
		this.checkOpen(topic);
		// None is sent when one of them cannot be encoded
		await this.send(topic, await Promise.all(messages.map((message) => this.encode(topic, message))), true);
	}

	/** null is a tombstone: the message has no value, and no codec writes it */
	private async encode(topic: string, message: KafkaBatchMessage): Promise<Message> {
		const { payload, key = null, headers, partition, timestamp = Date.now() } = message;
		const value = payload === null ? null : toKafkaValue(await this.codec.encode(payload, topic));
		return { key, value, headers: givenHeaders(headers), partition, timestamp: String(timestamp) };
	}

	/** The first message creates its topic, and the broker may need longer for that than the client tries */
	private async send(topic: string, messages: Message[], isBatch = false): Promise<void> {
		try {
			await untilReady(() => this.producer.send({ topic, messages }));
		} catch (cause) {
			if (!(cause instanceof MissingPartitionError)) throw cause;
			const { refused, known } = cause;
			const wrong = [...messages.entries()].filter(
				([, message]) => message === refused || (message.partition !== undefined && !known.has(message.partition))
			);
			const missing = new Set(wrong.map(([, { partition = cause.partition }]) => String(partition)));
			const indexes = wrong.map(([index]) => index);
			throw createError("ERR_PUBLISH", {
				topic,
				reason: `the topic has no partition ${new Intl.ListFormat("en", { type: "disjunction" }).format(missing)}`,
				entries: isBatch ? describeEntries(indexes, messages.length) : undefined,
			});
		}
	}

	private checkOpen(topic: string): void {
		if (!this._isConnected) throw createError("ERR_PUBLISH", { topic, reason: "the publisher is closed" });
	}

	async close(): Promise<void> {
		if (!this._isConnected) return;
		this._isConnected = false;
		this.onClose();
		await this.producer.disconnect();
	}
}
