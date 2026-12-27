/**
 * Redis Pub/Sub Publisher Adapter
 *
 * Implements IMQPublisherAdapter for Redis using ioredis.
 */

import type { Redis } from "ioredis";
import type { Codec, IMQPublisherAdapter, PublishOptions, PublishResult } from "testurio";
import {
	checkBatch,
	checkPublishOptions,
	checkText,
	createError,
	describeEntries,
	givenHeaders,
	headersOf,
	invalidOption,
	type OptionCheck,
	type OptionRules,
	patience,
	withLimit,
} from "testurio/internal";
import { commandFailure, isClosing, withoutSecrets } from "../connection";
import type { RedisEnvelopeBatchMessage } from "./pubsub.types";

const ADAPTER = "RedisPubSubAdapter";
const ENVELOPE_RULES: OptionRules = { key: checkText, headers: headersOf("string") };

const refuse: OptionCheck = (owner, path, value) => {
	const hint = "remove it, or set envelope: true when a Subscriber of testurio reads the message.";
	throw invalidOption(owner, path, "nothing, because Redis Pub/Sub has no keys and headers", value, hint);
};
const PLAIN_RULES: OptionRules = { key: refuse, headers: refuse };

/** How long the server may take to answer (ms), unless the user has set commandTimeout */
const ANSWER_LIMIT = 10_000;

/**
 * Redis Pub/Sub publisher adapter implementation.
 *
 * Wraps ioredis PUBLISH to implement the IMQPublisherAdapter interface.
 *
 * Redis Pub/Sub knows neither keys nor headers. With `envelope` they travel together with the payload.
 */
export class RedisPubSubPublisherAdapter implements IMQPublisherAdapter<PublishOptions, RedisEnvelopeBatchMessage> {
	private isClosed = false;
	private errorHandler?: (error: Error) => void;
	private readonly rules: OptionRules;

	constructor(
		private readonly redis: Redis,
		private readonly codec: Codec,
		private readonly envelope = false
	) {
		this.rules = envelope ? ENVELOPE_RULES : PLAIN_RULES;
	}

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
		checkPublishOptions(ADAPTER, options, this.rules);
		const wire = await this.encode(topic, payload, options);
		this.checkOpen(topic);
		try {
			return { receivers: await this.inTime(this.redis.publish(topic, wire)) };
		} catch (cause) {
			throw this.publishError(topic, cause);
		}
	}

	async publishBatch<T = unknown>(topic: string, messages: RedisEnvelopeBatchMessage<T>[]): Promise<PublishResult> {
		checkBatch(ADAPTER, messages, this.rules);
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
			const indexes = failed.map(([index]) => index);
			throw this.publishError(topic, cause, describeEntries(indexes, messages.length));
		}
		return { receivers: results.reduce((sum, [, receivers]) => sum + Number(receivers), 0) };
	}

	private async encode(topic: string, payload: unknown, options?: PublishOptions): Promise<string | Buffer> {
		const { key, headers } = options ?? {};
		const message = this.envelope
			? { payload, key, headers: headers && givenHeaders(headers), timestamp: Date.now() }
			: payload;
		const encoded = await this.codec.encode(message, topic);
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
