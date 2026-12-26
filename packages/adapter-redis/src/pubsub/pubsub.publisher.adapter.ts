/**
 * Redis Pub/Sub Publisher Adapter
 *
 * Implements IMQPublisherAdapter for Redis using ioredis.
 */

import type { Redis } from "ioredis";
import type { Codec, IMQPublisherAdapter, PublishOptions, PublishResult } from "testurio";
import { createError, patience, withLimit } from "testurio/internal";
import { commandFailure, isClosing, withoutSecrets } from "../connection";

/** How long the server may take to answer (ms), unless the user has set commandTimeout */
const ANSWER_LIMIT = 10_000;

/**
 * Redis Pub/Sub publisher adapter implementation.
 *
 * Wraps ioredis PUBLISH to implement the IMQPublisherAdapter interface.
 *
 * Note: Redis Pub/Sub doesn't support message keys or headers natively.
 * These are encoded into the message payload.
 */
export class RedisPubSubPublisherAdapter implements IMQPublisherAdapter {
	private isClosed = false;
	private errorHandler?: (error: Error) => void;

	constructor(
		private readonly redis: Redis,
		private readonly codec: Codec
	) {}

	get isConnected(): boolean {
		return !this.isClosed && this.redis.status === "ready";
	}

	/** Listen to the connection, which is ready already */
	async connect(): Promise<void> {
		// One report for each loss, not one for every attempt to connect again
		let isReported = false;
		this.redis.on("ready", () => {
			isReported = false;
		});
		this.redis.on("error", (error: Error) => {
			if (this.isClosed || isClosing(this.redis) || isReported) return;
			isReported = true;
			this.errorHandler?.(withoutSecrets(this.redis, error));
		});
	}

	onError(handler: (error: Error) => void): void {
		this.errorHandler = handler;
	}

	async publish<T = unknown>(topic: string, payload: T, options?: PublishOptions): Promise<PublishResult> {
		const wire = await this.encode(topic, payload, options);
		this.checkOpen(topic);
		try {
			return { receivers: await this.inTime(this.redis.publish(topic, wire)) };
		} catch (cause) {
			throw this.publishError(topic, cause);
		}
	}

	async publishBatch<T = unknown>(
		topic: string,
		messages: Array<{
			payload: T;
			key?: string;
			headers?: Record<string, string>;
		}>
	): Promise<PublishResult> {
		const pipeline = this.redis.pipeline();
		for (const { payload, key, headers } of messages) {
			pipeline.publish(topic, await this.encode(topic, payload, { key, headers }));
		}
		this.checkOpen(topic);

		let results: Awaited<ReturnType<typeof pipeline.exec>>;
		try {
			results = await this.inTime(pipeline.exec());
		} catch (cause) {
			throw this.publishError(topic, cause);
		}
		if (!results) throw this.publishError(topic, new Error("Redis gave no result"));

		const failed = [...results.entries()].filter(([, [error]]) => error);
		if (failed.length > 0) {
			const [[, [cause]]] = failed;
			const numbers = new Intl.ListFormat("en").format(failed.map(([index]) => String(index + 1)));
			const word = failed.length === 1 ? "entry" : "entries";
			throw this.publishError(topic, cause, ` (${word} ${numbers} of ${messages.length})`);
		}
		return { receivers: results.reduce((sum, [, receivers]) => sum + Number(receivers), 0) };
	}

	/** Redis knows neither keys nor headers, so they travel together with the payload */
	private async encode(topic: string, payload: unknown, options?: PublishOptions): Promise<string | Buffer> {
		const envelope = { payload, key: options?.key, headers: options?.headers, timestamp: Date.now() };
		const encoded = await this.codec.encode(envelope, topic);
		// Bytes of a binary codec go out as they are
		return typeof encoded === "string" ? encoded : Buffer.from(encoded);
	}

	private checkOpen(topic: string): void {
		if (this.isClosed) throw createError("ERR_PUBLISH", { topic, reason: "the publisher is closed" });
	}

	private inTime<T>(work: Promise<T>): Promise<T> {
		// ioredis itself applies commandTimeout
		const limit = this.redis.options.commandTimeout === undefined ? ANSWER_LIMIT : 0;
		return withLimit(work, patience(limit), () => new Error(`the server did not answer within ${limit} ms`));
	}

	private publishError(topic: string, cause: unknown, entries?: string): Error {
		return createError("ERR_PUBLISH", { topic, reason: commandFailure(this.redis, cause), entries }, { cause });
	}

	async close(): Promise<void> {
		// Other publishers use the connection as well, the adapter ends it
		this.isClosed = true;
	}
}
