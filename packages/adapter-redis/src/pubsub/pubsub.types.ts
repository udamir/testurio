/**
 * Redis Pub/Sub Adapter Types
 *
 * Configuration and type definitions for the Redis MQ (Pub/Sub) adapter.
 */

import type { RedisOptions } from "ioredis";
import type { PublishOptions } from "testurio";

/** What the config of every address has */
export interface RedisPubSubSettings<E extends boolean = boolean, P extends boolean = boolean> {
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
	usePatterns?: P;

	/**
	 * Send and read `{ payload, key, headers, timestamp }` instead of the payload alone. Both sides have to
	 * use it. Needed for keys and headers, which Redis Pub/Sub does not have.
	 * @default false
	 */
	envelope?: E;
}

/** Where Redis is: a host, a socket or sentinels */
export type RedisPubSubAddress =
	| {
			redisOptions: RedisOptions &
				({ path: string } | { sentinels: NonNullable<RedisOptions["sentinels"]> } | { host: string });
	  }
	| { host: string };

/**
 * A config with an address. What a type argument promises has to be in it: without `envelope: true` there are no
 * keys.
 */
export type RedisPubSubCheckedConfig<E extends boolean, P extends boolean> = RedisPubSubSettings<E, P> &
	RedisPubSubAddress &
	({ envelope: NoInfer<E> } | ([false] extends [E] ? unknown : never)) &
	({ usePatterns: NoInfer<P> } | ([false] extends [P] ? unknown : never));

/**
 * Redis Pub/Sub adapter configuration. Without type arguments it is the one of every adapter, which an interface
 * can extend. The compiler does not look for an address in it.
 *
 * @template E - The option `envelope`
 * @template P - The option `usePatterns`
 */
export type RedisPubSubAdapterConfig<E extends boolean = boolean, P extends boolean = boolean> = [
	boolean,
	boolean,
] extends [E, P]
	? RedisPubSubSettings
	: RedisPubSubCheckedConfig<E, P>;

/** Redis Pub/Sub has no keys and headers. They need `envelope: true`. */
export interface RedisPubSubPublishOptions {
	key?: undefined;
	headers?: undefined;
}

/** An entry of `publishBatch()` */
export interface RedisPubSubBatchMessage<TPayload = unknown> extends RedisPubSubPublishOptions {
	payload: TPayload;
}

/** An entry of `publishBatch()` with `envelope: true` */
export interface RedisEnvelopeBatchMessage<TPayload = unknown> extends PublishOptions {
	payload: TPayload;
}

/** A received message */
export interface RedisPubSubMessage<TPayload = unknown> {
	/** The channel */
	topic: string;
	payload: TPayload;
	metadata: RedisPubSubMessageMetadata;
}

/** A received message with `envelope: true` */
export interface RedisEnvelopeMessage<TPayload = unknown> extends RedisPubSubMessage<TPayload> {
	key?: string;
	headers?: Record<string, string>;
	/** When it was sent, in milliseconds */
	timestamp: number;
}

/**
 * Redis Pub/Sub message metadata
 *
 * The field `metadata` of a received message.
 */
export interface RedisPubSubMessageMetadata {
	/**
	 * The channel the message was received on
	 */
	channel: string;

	/**
	 * With `usePatterns`, the name of the test case that matched this message. With several it is the one that was
	 * subscribed first.
	 */
	pattern?: string;

	/**
	 * Whether this was a pattern subscription
	 */
	isPattern: boolean;
}

/** A message is no metadata, its field `metadata` is */
type NoMessage<M> = M extends { payload: unknown } ? never : unknown;

/**
 * Type guard to check if metadata is Redis Pub/Sub metadata, for an adapter that is chosen at run time
 */
export function isRedisPubSubMetadata<M>(
	metadata: M & NoMessage<M>
): metadata is M & NoMessage<M> & RedisPubSubMessageMetadata {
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
export function getChannel(metadata: RedisPubSubMessageMetadata): string {
	return metadata.channel;
}

/**
 * Extract pattern from Redis message metadata
 */
export function getPattern(metadata: RedisPubSubMessageMetadata): string | undefined {
	return metadata.pattern;
}

/**
 * Check if message was received via pattern subscription
 */
export function isPatternSubscription(metadata: RedisPubSubMessageMetadata): boolean {
	return metadata.isPattern;
}
