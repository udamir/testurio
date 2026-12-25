/**
 * Redis Pub/Sub Subscriber Adapter
 *
 * Implements IMQSubscriberAdapter for Redis using ioredis.
 * Supports dynamic topic subscription via subscribe()/unsubscribe().
 */

import type { Redis } from "ioredis";
import type { Codec, IMQSubscriberAdapter, QueueMessage } from "testurio";
import { createError } from "testurio/internal";
import { closeClient, commandFailure, isClosing, withoutSecrets } from "../connection";
import type { RedisPubSubMessageMetadata } from "./pubsub.types";

/**
 * Message envelope structure used by publisher
 */
interface MessageEnvelope {
	payload: unknown;
	key?: string;
	headers?: Record<string, string>;
	timestamp?: number;
}

/**
 * Redis Pub/Sub subscriber adapter implementation.
 *
 * Wraps ioredis SUBSCRIBE/PSUBSCRIBE to implement the IMQSubscriberAdapter interface.
 * Topics are subscribed dynamically via subscribe()/unsubscribe().
 */
export class RedisPubSubSubscriberAdapter implements IMQSubscriberAdapter<QueueMessage> {
	readonly id: string;
	private isClosed = false;
	private messageHandler?: (topic: string, message: QueueMessage) => void;
	private errorHandler?: (error: Error) => void;
	private disconnectHandler?: () => void;
	private subscribedTopics: Set<string> = new Set();

	constructor(
		private readonly redis: Redis,
		private readonly codec: Codec,
		private readonly usePatterns: boolean = false
	) {
		this.id = `redis-sub-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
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
		if (this.usePatterns) {
			this.redis.on("pmessageBuffer", (pattern: Buffer, channel: Buffer, message: Buffer) => {
				void this.handleMessage(channel.toString("utf8"), message, pattern.toString("utf8"));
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
			this.disconnectHandler?.();
		});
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
				await (this.usePatterns ? this.redis.psubscribe(t) : this.redis.subscribe(t));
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
			if (this.usePatterns) {
				await this.redis.punsubscribe(t);
			} else {
				await this.redis.unsubscribe(t);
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

	private async handleMessage(channel: string, rawMessage: Buffer, pattern?: string): Promise<void> {
		if (!this.messageHandler || this.isClosed) {
			return;
		}

		try {
			// Decode envelope — pass raw bytes to the codec; the codec normalizes.
			// R1: the dispatch key is the CONCRETE channel, never `pattern ?? channel`.
			const envelope = (await this.codec.decode(rawMessage, this.keyForCodec(channel, pattern))) as MessageEnvelope;

			// Build Redis-specific metadata
			const metadata: RedisPubSubMessageMetadata = {
				channel,
				pattern,
				isPattern: pattern !== undefined,
			};

			const queueMessage: QueueMessage = {
				topic: channel,
				payload: envelope.payload,
				key: envelope.key,
				headers: envelope.headers,
				timestamp: envelope.timestamp,
				metadata,
			};

			// Pass pattern as topic for pattern subscriptions, channel otherwise
			// Adapter normalizes topic to what was subscribed (pattern or exact channel)
			const topic = pattern ?? channel;
			this.messageHandler(topic, queueMessage);
		} catch (error) {
			this.errorHandler?.(error instanceof Error ? error : new Error(String(error)));
		}
	}

	onMessage(handler: (topic: string, message: QueueMessage) => void): void {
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
