/**
 * Redis Pub/Sub Subscriber Adapter
 *
 * Implements IMQSubscriberAdapter for Redis using ioredis.
 * Supports dynamic topic subscription via subscribe()/unsubscribe().
 */

import { setTimeout as sleep } from "node:timers/promises";
import type { Redis } from "ioredis";
import { type Codec, CodecError, type IMQSubscriberAdapter } from "testurio";
import { createError, isObject } from "testurio/internal";
import { closeClient, commandFailure, isClosing, withoutSecrets } from "../connection";
import { PatternCopies } from "./pubsub.copies";
import type { RedisEnvelopeMessage, RedisPubSubMessage, RedisPubSubMessageMetadata } from "./pubsub.types";

/** What a message of `envelope: true` holds */
type Envelope = Omit<RedisEnvelopeMessage, "topic" | "metadata">;

/** How long the report of a lost connection waits for the codec of the last message (ms) */
const LAST_MESSAGE_LIMIT = 100;

const isText = (value: unknown) => typeof value === "string";

function isEnvelope(value: unknown): value is Omit<Envelope, "timestamp"> & { timestamp: number | string } {
	if (!isObject(value) || !("payload" in value)) return false;
	const { key = "", headers = {}, timestamp } = value;
	// A binary codec reads an int64 as a text
	const time = isText(timestamp) ? Number(timestamp || Number.NaN) : timestamp;
	return isText(key) && isObject(headers) && Object.values(headers).every(isText) && Number.isFinite(time);
}

type AnyMessage = RedisEnvelopeMessage | RedisPubSubMessage;
type MessageHandler = (topic: string, message: AnyMessage, subscriptions: readonly string[]) => void;

/**
 * Redis Pub/Sub subscriber adapter implementation.
 *
 * Wraps ioredis SUBSCRIBE/PSUBSCRIBE to implement the IMQSubscriberAdapter interface.
 * Topics are subscribed dynamically via subscribe()/unsubscribe().
 */
export class RedisPubSubSubscriberAdapter implements IMQSubscriberAdapter<AnyMessage, undefined> {
	readonly id: string;
	private isClosed = false;
	private messageHandler?: MessageHandler;
	private errorHandler?: (error: Error) => void;
	private disconnectHandler?: () => void;
	private subscribedTopics: Set<string> = new Set();
	/** With patterns */
	private readonly copies?: PatternCopies;

	constructor(
		private readonly redis: Redis,
		private readonly codec: Codec,
		usePatterns: boolean = false,
		private readonly envelope: boolean = false
	) {
		this.id = `redis-sub-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
		if (usePatterns) {
			this.copies = new PatternCopies(redis, (channel, content, names) => this.handleMessage(channel, content, names));
		}
	}

	get isConnected(): boolean {
		return !this.isClosed && this.redis.status === "ready";
	}

	/**
	 * Set up message and error handlers. The connection is ready already.
	 */
	async connect(): Promise<void> {
		// Set up message handler — use the `*Buffer` event variants so the codec
		// receives raw payload bytes. Wire-format normalization (text vs binary)
		// is the codec's responsibility, not the adapter's.
		const { copies } = this;
		if (copies) {
			this.redis.on("pmessageBuffer", (pattern: Buffer, channel: Buffer, message: Buffer) => {
				copies.add(pattern.toString("utf8"), channel.toString("utf8"), message);
			});
		} else {
			this.redis.on("messageBuffer", (channel: Buffer, message: Buffer) => {
				void this.handleMessage(channel.toString("utf8"), message);
			});
		}

		// ioredis connects again and restores the subscriptions, but messages in between are lost. One report
		// for each loss, not one for every attempt.
		let isLost = false;
		let isReported = false;
		this.redis.on("ready", () => {
			isLost = false;
			isReported = false;
		});
		this.redis.on("error", (error: Error) => {
			if (this.isClosed || isClosing(this.redis) || isReported) return;
			isReported = true;
			this.errorHandler?.(withoutSecrets(this.redis, error));
		});
		this.redis.on("close", () => {
			if (this.isClosed || isClosing(this.redis) || isLost) return;
			isLost = true;
			void this.handleLoss();
		});
	}

	/** The loss ends all waits, so a message whose copies were still arriving comes before it, if its codec is fast */
	private async handleLoss(): Promise<void> {
		if (this.copies)
			await Promise.race([this.copies.disconnected(), sleep(LAST_MESSAGE_LIMIT, undefined, { ref: false })]);
		if (!this.isClosed) this.disconnectHandler?.();
	}

	/**
	 * Subscribe to a topic or batch of topics dynamically.
	 * Redis pubsub starts delivering as soon as the subscribe ACK lands —
	 * no separate startConsuming activation needed (no body to fold in).
	 */
	async subscribe(topic: string | string[]): Promise<void> {
		const inputTopics = Array.isArray(topic) ? topic : [topic];
		for (const t of inputTopics) {
			if (this.subscribedTopics.has(t)) continue;
			try {
				await (this.copies ?? this.redis).subscribe(t);
			} catch (cause) {
				throw createError("ERR_SUBSCRIBE", { topics: [t], reason: commandFailure(this.redis, cause) }, { cause });
			}
			this.subscribedTopics.add(t);
		}
	}

	/**
	 * Unsubscribe from a topic or batch.
	 */
	async unsubscribe(topic: string | string[]): Promise<void> {
		const inputTopics = Array.isArray(topic) ? topic : [topic];
		for (const t of inputTopics) {
			if (!this.subscribedTopics.has(t)) continue;
			await (this.copies ?? this.redis).unsubscribe(t);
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
	 * R1 / R6 (task 034): return the **concrete** channel the message arrived
	 * on, for use as the codec dispatch key. MUST be `channel` — NEVER
	 * `pattern ?? channel`, the subscription pattern, or any glob mask.
	 *
	 * The `_pattern` arg is present (and underscore-prefixed) so the helper's
	 * intent — "I deliberately did not pick `pattern`" — is explicit. The
	 * caller passes the subscription pattern only so a future reader cannot
	 * miss that the choice between `channel` and `pattern` was considered.
	 *
	 * Audit handle: grep `keyForCodec` to verify no adapter is passing a
	 * subscription pattern as the codec dispatch key.
	 */
	private keyForCodec(channel: string, _pattern?: string): string {
		return channel;
	}

	/** @param patterns - Those that match, none without the option `usePatterns` */
	private async handleMessage(channel: string, rawMessage: Buffer, patterns: readonly string[] = []): Promise<void> {
		if (!this.messageHandler || this.isClosed) {
			return;
		}

		const [pattern] = patterns;
		try {
			// Pass raw bytes to the codec; the codec normalizes.
			// R1: the dispatch key is the CONCRETE channel, never `pattern ?? channel`.
			const decoded = await this.codec.decode(rawMessage, this.keyForCodec(channel, pattern));

			// Build Redis-specific metadata
			const metadata: RedisPubSubMessageMetadata = {
				channel,
				pattern,
				isPattern: pattern !== undefined,
			};

			const content = this.envelope ? this.contentOf(decoded) : { payload: decoded };
			const message = { topic: channel, ...content, metadata };

			this.messageHandler(channel, message, pattern === undefined ? [channel] : patterns);
		} catch (error) {
			this.errorHandler?.(error instanceof Error ? error : new Error(String(error)));
		}
	}

	private contentOf(decoded: unknown): Envelope {
		if (!isEnvelope(decoded)) {
			const reason = "the message is not in the form { payload, key, headers, timestamp } of envelope: true";
			throw CodecError.decodeError(this.codec.name, new Error(reason), decoded);
		}
		const { payload, key, headers, timestamp } = decoded;
		return { payload, key, headers, timestamp: Number(timestamp) };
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

	/** Ends the connection as well, because it belongs to this subscriber only */
	async close(): Promise<void> {
		this.isClosed = true;
		this.subscribedTopics.clear();
		await closeClient(this.redis);
	}
}
