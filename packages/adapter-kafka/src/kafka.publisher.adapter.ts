/**
 * Kafka Publisher Adapter
 *
 * Implements IMQPublisherAdapter for Kafka using KafkaJS.
 */

import type { Message, Producer } from "kafkajs";
import type { Codec, IMQPublisherAdapter, PublishOptions } from "testurio";
import { createError } from "testurio/internal";
import { untilReady } from "./util";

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
export class KafkaPublisherAdapter implements IMQPublisherAdapter {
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

	async publish<T = unknown>(topic: string, payload: T, options?: PublishOptions): Promise<void> {
		this.checkOpen(topic);

		const encoded = await this.codec.encode(payload, topic);
		const value = toKafkaValue(encoded);

		await this.send(topic, [
			{
				key: options?.key ?? null,
				value,
				headers: options?.headers
					? Object.fromEntries(Object.entries(options.headers).map(([k, v]) => [k, Buffer.from(v)]))
					: undefined,
			},
		]);
	}

	async publishBatch<T = unknown>(
		topic: string,
		messages: Array<{ payload: T; key?: string; headers?: Record<string, string> }>
	): Promise<void> {
		this.checkOpen(topic);

		const kafkaMessages = await Promise.all(
			messages.map(async (msg) => {
				const encoded = await this.codec.encode(msg.payload, topic);
				return {
					key: msg.key ?? null,
					value: toKafkaValue(encoded),
					headers: msg.headers
						? Object.fromEntries(Object.entries(msg.headers).map(([k, v]) => [k, Buffer.from(v)]))
						: undefined,
				};
			})
		);

		await this.send(topic, kafkaMessages);
	}

	/** The first message creates its topic, and the broker may need longer for that than the client tries */
	private async send(topic: string, messages: Message[]): Promise<void> {
		await untilReady(() => this.producer.send({ topic, messages }));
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
