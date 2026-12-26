/**
 * RabbitMQ Adapter Types
 *
 * Configuration and type definitions for the RabbitMQ MQ adapter.
 */

import type { ConnectionOptions } from "node:tls";
import type { Options } from "amqplib";
import type { PublishOptions, QueueMessage } from "testurio";
import { isObject } from "testurio/internal";

/** What the config of every mode has */
export interface RabbitMQConnectionConfig {
	/**
	 * RabbitMQ connection URL
	 * @example "amqp://localhost:5672"
	 * @example "amqp://user:password@localhost:5672/vhost"
	 */
	url: string;

	/**
	 * Whether the exchange should survive broker restarts
	 * @default true
	 */
	durable?: boolean;

	/**
	 * Socket options for connection, with those of TLS for `amqps`, for example `ca`. `timeout` is the limit
	 * for connecting in ms, by default 5000.
	 */
	socketOptions?: Options.Connect & ConnectionOptions & { timeout?: number };

	/**
	 * Prefetch count for consumers
	 * @default 1
	 */
	prefetch?: number;

	/**
	 * Whether the broker may forget a message as soon as it is sent. With `false` a message is acknowledged
	 * after its `onMessage` hooks have run, and rejected without requeue when one of them fails. A message
	 * for a wait step is acknowledged when it arrives.
	 * @default true
	 */
	autoAck?: boolean;

	/**
	 * Options of the queues that testurio creates. An existing queue is used as it is.
	 */
	queueOptions?: Options.AssertQueue;

	/**
	 * Connection heartbeat in seconds, 0 to have none. It wins over the one in the URL.
	 * Default: what the broker suggests, 60 in most cases
	 */
	heartbeat?: number;
}

/**
 * Without an exchange a topic is the name of a queue. A queue gives each message to one consumer only, so
 * patterns and more than one subscriber for a topic need an exchange.
 */
export interface RabbitMQQueueConfig extends RabbitMQConnectionConfig {
	exchange?: undefined;
	exchangeType?: undefined;
}

/** A topic exchange. A subscriber can use patterns: `*` for one word, `#` for any number of words. */
export interface RabbitMQTopicConfig extends RabbitMQConnectionConfig {
	/** Exchange name. The topic of a message is its routing key. */
	exchange: string;
	/** @default "topic" */
	exchangeType?: "topic";
}

/** An exchange of a given type. With `fanout` and `headers` every subscribed name gets every message. */
export interface RabbitMQExchangeConfig<M extends RabbitMQExchangeType> extends RabbitMQConnectionConfig {
	/** Exchange name. The topic of a message is its routing key. */
	exchange: string;
	exchangeType: M;
}

export type RabbitMQExchangeType = "topic" | "direct" | "fanout" | "headers";
/** The type of the exchange, or `queue` without one */
export type RabbitMQMode = "queue" | RabbitMQExchangeType;

/** A config of which the mode is known at run time */
export interface RabbitMQAnyConfig extends RabbitMQConnectionConfig {
	/** Exchange name. The topic of a message is its routing key. Without it a topic is the name of a queue. */
	exchange?: string;
	/** Only with an exchange. @default "topic" */
	exchangeType?: RabbitMQExchangeType;
}

/**
 * RabbitMQ adapter configuration. Without a type argument it is the one of every mode, which an interface can
 * extend. The compiler does not see there whether a type has its exchange.
 */
export type RabbitMQAdapterConfig<M extends RabbitMQMode = RabbitMQMode> = [RabbitMQMode] extends [M]
	? RabbitMQAnyConfig
	: M extends "queue"
		? RabbitMQQueueConfig
		: M extends "topic"
			? RabbitMQTopicConfig
			: RabbitMQExchangeConfig<Exclude<M, "queue" | "topic">>;

/** How the names of a subscription are read, see `IMQAdapter.patterns` */
export interface RabbitMQPatterns {
	queue: "none";
	topic: "amqp";
	direct: "none";
	fanout: "all";
	headers: "all";
}

/**
 * Options for publishing a message
 */
export interface RabbitMQPublishOptions extends Omit<PublishOptions, "headers"> {
	/** A number or a boolean keeps its type */
	headers?: Record<string, string | number | boolean | undefined>;

	/**
	 * Routing key, or name of the queue without an exchange
	 * @default the topic
	 */
	routingKey?: string;

	/** For example `application/json`. Without it the message has none. */
	contentType?: string;

	/** For example `gzip`. The codec has to encode it so. */
	contentEncoding?: string;

	/** Tells which request a reply belongs to */
	correlationId?: string;

	/** Queue for the reply */
	replyTo?: string;

	/** After how many milliseconds in a queue the message expires */
	expiration?: number;

	/** @default a random one */
	messageId?: string;

	/** What the message is, for example `order.created` */
	type?: string;

	/** Program that sends the message */
	appId?: string;

	/** From 0 to 255, for a queue with priorities */
	priority?: number;
}

/**
 * A message of `publishBatch()`
 */
export interface RabbitMQBatchMessage<TPayload = unknown> extends RabbitMQPublishOptions {
	payload: TPayload;
}

/** AMQP has no message key. This header carries it. */
export const KEY_HEADER = "x-testurio-key";

/** One entry of the header `x-death`, which the broker adds to a dead letter */
export interface RabbitMQDeath {
	count: number;
	reason: "rejected" | "expired" | "maxlen" | "delivery_limit";
	queue: string;
	exchange: string;
	"routing-keys": string[];
	/** `value` in seconds */
	time: { "!": "timestamp"; value: number };
}

/** What a header can hold: every type of AMQP */
export type RabbitMQHeaderValue =
	| string
	| number
	| boolean
	| null
	| Uint8Array
	| RabbitMQHeaderValue[]
	| { [name: string]: RabbitMQHeaderValue };

export interface RabbitMQHeaders {
	"x-death"?: RabbitMQDeath[];
	[name: string]: RabbitMQHeaderValue | RabbitMQDeath[] | undefined;
}

/**
 * RabbitMQ message metadata
 *
 * The field `metadata` of a received message.
 */
export interface RabbitMQMessageMetadata {
	/**
	 * Consumer tag
	 */
	consumerTag: string;

	/**
	 * Delivery tag for acknowledgment
	 */
	deliveryTag: number;

	/**
	 * Whether the message was redelivered
	 */
	redelivered: boolean;

	/**
	 * Exchange the message was published to
	 */
	exchange: string;

	/**
	 * Actual routing key from the message
	 */
	routingKey: string;

	/**
	 * The first name of the test case that matched this message: for a topic exchange it can be a pattern with
	 * `#` or `*`. Without one it is the routing key.
	 */
	subscriptionPattern: string;

	/**
	 * Message properties, as they were sent
	 */
	properties: {
		contentType?: string;
		contentEncoding?: string;
		correlationId?: string;
		replyTo?: string;
		expiration?: string;
		messageId?: string;
		/** In seconds, as AMQP has it. `message.timestamp` is in milliseconds. */
		timestamp?: number;
		type?: string;
		userId?: string;
		appId?: string;
		priority?: number;
		/** With their own types. `message.headers` has them as texts. */
		headers: RabbitMQHeaders;
	};
}

/** A received message. `timestamp` is in milliseconds, and missing when the sender gave none. */
export interface RabbitMQMessage<TPayload = unknown> extends QueueMessage<RabbitMQMessageMetadata, TPayload> {
	metadata: RabbitMQMessageMetadata;
}

/** A message is no metadata, its field `metadata` is */
type NoMessage<M> = M extends { payload: unknown } ? never : unknown;

/**
 * Type guard to check if metadata is RabbitMQ metadata, for an adapter that is chosen at run time
 */
export function isRabbitMQMetadata<M>(
	metadata: M & NoMessage<M>
): metadata is M & NoMessage<M> & RabbitMQMessageMetadata {
	return (
		isObject(metadata) &&
		typeof metadata.consumerTag === "string" &&
		typeof metadata.deliveryTag === "number" &&
		typeof metadata.routingKey === "string" &&
		typeof metadata.subscriptionPattern === "string" &&
		isObject(metadata.properties) &&
		isObject(metadata.properties.headers)
	);
}

/**
 * Extract RabbitMQ routing key from message metadata
 */
export function getRoutingKey(metadata: RabbitMQMessageMetadata): string {
	return metadata.routingKey;
}

/**
 * Extract RabbitMQ delivery tag from message metadata
 */
export function getDeliveryTag(metadata: RabbitMQMessageMetadata): number {
	return metadata.deliveryTag;
}

/**
 * Check if message was redelivered
 */
export function isRedelivered(metadata: RabbitMQMessageMetadata): boolean {
	return metadata.redelivered;
}
