/**
 * Redis Pub/Sub Adapter Types
 *
 * Configuration and type definitions for the Redis MQ (Pub/Sub) adapter.
 */

import type { RedisOptions } from "ioredis";
import type { PublishOptions } from "testurio";

/**
 * Redis Pub/Sub adapter configuration
 */
export interface RedisPubSubAdapterConfig {
	/**
	 * Redis host. Required, unless `redisOptions` has a `path` or `sentinels`.
	 */
	host?: string;

	/**
	 * Redis port
	 * @default 6379
	 */
	port?: number;

	/**
	 * Redis password
	 */
	password?: string;

	/**
	 * Redis database number
	 * @default 0
	 */
	db?: number;

	/**
	 * Connection name
	 */
	name?: string;

	/**
	 * Enable TLS
	 */
	tls?: boolean;

	/**
	 * Additional ioredis options
	 */
	redisOptions?: RedisOptions;

	/**
	 * Support pattern subscriptions (PSUBSCRIBE)
	 * @default false
	 */
	usePatterns?: boolean;

	/**
	 * Send and read `{ payload, key, headers, timestamp }` instead of the payload alone. Both sides have to
	 * use it. Needed for keys and headers, which Redis Pub/Sub does not have.
	 * @default false
	 */
	envelope?: boolean;
}

/** A message of `publishBatch()`. `key` and `headers` need `envelope: true`. */
export interface RedisEnvelopeBatchMessage<TPayload = unknown> extends PublishOptions {
	payload: TPayload;
}

/**
 * Redis Pub/Sub message metadata
 *
 * Broker-specific metadata returned with received messages.
 * Use this interface to interpret QueueMessage.metadata.
 */
export interface RedisPubSubMessageMetadata {
	/**
	 * The channel the message was received on
	 */
	channel: string;

	/**
	 * The pattern that matched (for pattern subscriptions)
	 */
	pattern?: string;

	/**
	 * Whether this was a pattern subscription
	 */
	isPattern: boolean;
}

/**
 * Type guard to check if metadata is Redis Pub/Sub metadata
 */
export function isRedisPubSubMetadata(metadata: unknown): metadata is RedisPubSubMessageMetadata {
	return (
		typeof metadata === "object" &&
		metadata !== null &&
		"channel" in metadata &&
		"isPattern" in metadata &&
		typeof (metadata as RedisPubSubMessageMetadata).channel === "string" &&
		typeof (metadata as RedisPubSubMessageMetadata).isPattern === "boolean"
	);
}

/**
 * Extract channel from Redis message metadata
 */
export function getChannel(metadata: unknown): string | undefined {
	if (isRedisPubSubMetadata(metadata)) {
		return metadata.channel;
	}
	return undefined;
}

/**
 * Extract pattern from Redis message metadata
 */
export function getPattern(metadata: unknown): string | undefined {
	if (isRedisPubSubMetadata(metadata)) {
		return metadata.pattern;
	}
	return undefined;
}

/**
 * Check if message was received via pattern subscription
 */
export function isPatternSubscription(metadata: unknown): boolean | undefined {
	if (isRedisPubSubMetadata(metadata)) {
		return metadata.isPattern;
	}
	return undefined;
}
