/**
 * Kafka Adapter Types
 *
 * Configuration and type definitions for the Kafka MQ adapter. The types of the Kafka client library
 * are not part of them.
 */

import type { Socket } from "node:net";
import type { ConnectionOptions } from "node:tls";
import type { PublishOptions, QueueMessage } from "testurio";

/** How often and how long a request is repeated */
export interface KafkaRetryOptions {
	/** Longest pause between two attempts in ms */
	maxRetryTime?: number;
	/** First pause in ms */
	initialRetryTime?: number;
	/** Randomness of the pause, from 0 to 1 */
	factor?: number;
	/** What the pause is multiplied with after each attempt */
	multiplier?: number;
	/** Attempts after the first one */
	retries?: number;
}

export interface KafkaConsumerRetryOptions extends KafkaRetryOptions {
	/** Whether a consumer starts again after an error that it could not recover from */
	restartOnFailure?: (error: Error) => Promise<boolean>;
}

/** 0: nothing, 1: errors, 2: warnings, 4: info, 5: debug */
export type KafkaLogLevel = 0 | 1 | 2 | 4 | 5;

export interface KafkaLogEntry {
	namespace: string;
	level: number;
	label: string;
	log: { readonly timestamp: string; readonly message: string; [key: string]: unknown };
}

/** A SASL mechanism of your own */
export interface KafkaSaslMechanism {
	mechanism: string;
	authenticationProvider: (args: {
		host: string;
		port: number;
		saslAuthenticate: <T>(args: {
			request: { encode: () => Buffer | Promise<Buffer> };
			response?: { decode: (response: Buffer) => Buffer | Promise<Buffer>; parse: (data: Buffer) => T };
		}) => Promise<unknown>;
	}) => { authenticate: () => Promise<void> };
}

export type KafkaSaslOptions =
	| { mechanism: "plain"; username: string; password: string }
	| { mechanism: "scram-sha-256"; username: string; password: string }
	| { mechanism: "scram-sha-512"; username: string; password: string }
	| {
			mechanism: "aws";
			authorizationIdentity: string;
			accessKeyId: string;
			secretAccessKey: string;
			sessionToken?: string;
	  }
	| { mechanism: "oauthbearer"; oauthBearerProvider: () => Promise<{ value: string }> }
	| KafkaSaslMechanism;

/** Further options of the connection. They win over the other options of the adapter. */
export interface KafkaClientOptions {
	connectionTimeout?: number;
	authenticationTimeout?: number;
	reauthenticationThreshold?: number;
	requestTimeout?: number;
	enforceRequestTimeout?: boolean;
	retry?: KafkaRetryOptions;
	socketFactory?: (args: { host: string; port: number; ssl: ConnectionOptions; onConnect: () => void }) => Socket;
	logCreator?: (level: number) => (entry: KafkaLogEntry) => void;
}

export interface KafkaPartitionerArgs {
	topic: string;
	partitionMetadata: Array<{ partitionId: number; leader: number; replicas: number[]; isr: number[] }>;
	message: {
		key?: Buffer | string | null;
		value: Buffer | string | null;
		partition?: number;
		headers?: Record<string, Buffer | string | Array<Buffer | string> | undefined>;
		timestamp?: string;
	};
}

export interface KafkaProducerOptions {
	/** Chooses the partition of a message. By default it depends on the key. */
	createPartitioner?: () => (args: KafkaPartitionerArgs) => number;
	retry?: KafkaRetryOptions;
	metadataMaxAge?: number;
	allowAutoTopicCreation?: boolean;
	idempotent?: boolean;
	transactionalId?: string;
	transactionTimeout?: number;
	maxInFlightRequests?: number;
}

export interface KafkaConsumerOptions {
	metadataMaxAge?: number;
	sessionTimeout?: number;
	rebalanceTimeout?: number;
	heartbeatInterval?: number;
	maxBytesPerPartition?: number;
	minBytes?: number;
	maxBytes?: number;
	/**
	 * How long the broker holds a request for messages when there are none. Closing a subscriber can
	 * take as long.
	 * @default 100
	 */
	maxWaitTimeInMs?: number;
	retry?: KafkaConsumerRetryOptions;
	allowAutoTopicCreation?: boolean;
	maxInFlightRequests?: number;
	readUncommitted?: boolean;
	rackId?: string;
}

/**
 * Parameters of a subscription, for one call of `subscribe(topic, params)` or for all of them in
 * `KafkaAdapterConfig.defaultSubscribeParams`.
 */
export interface KafkaSubscribeParams {
	/**
	 * Consumer group of all test cases. Only `defaultSubscribeParams` can set it.
	 *
	 * Leave it out: every test case then gets a group of its own and sees all messages. With a
	 * `groupId` Kafka gives each message to only one of the test cases that run at the same time, and
	 * these have to subscribe to the same topics.
	 */
	groupId?: string;
	/**
	 * Whether a new topic is read from its beginning, unless the group has read it before. The first
	 * value for a topic counts.
	 * @default false
	 */
	fromBeginning?: boolean;
}

/** Parameters of `subscribe(topic, params)`. The consumer group is the same for all topics of the adapter. */
export type KafkaTopicParams = Omit<KafkaSubscribeParams, "groupId">;

/**
 * Kafka adapter configuration
 */
export interface KafkaAdapterConfig {
	/**
	 * Kafka broker addresses
	 * @example ["localhost:9092", "localhost:9093"]
	 */
	brokers: string[];

	/**
	 * Client ID for this adapter instance
	 * @default "testurio-kafka-adapter"
	 */
	clientId?: string;

	/** Defaults for every subscription of this adapter */
	defaultSubscribeParams?: KafkaSubscribeParams;

	/**
	 * Limit for connecting to a broker in milliseconds
	 * @default 10000 (3000 when `testMode` is enabled)
	 */
	connectionTimeout?: number;

	/**
	 * Request timeout in milliseconds
	 * @default 30000
	 */
	requestTimeout?: number;

	/**
	 * SSL/TLS configuration
	 */
	ssl?: boolean | ConnectionOptions;

	/**
	 * SASL authentication configuration
	 */
	sasl?: KafkaSaslOptions;

	/**
	 * Log level of the Kafka client: 0 nothing, 1 errors, 2 warnings, 4 info, 5 debug
	 * @default 2
	 */
	logLevel?: KafkaLogLevel;

	/**
	 * Further options of the connection
	 */
	kafkaOptions?: KafkaClientOptions;

	/**
	 * Producer-specific configuration
	 */
	producerOptions?: KafkaProducerOptions;

	/**
	 * Consumer-specific configuration
	 */
	consumerOptions?: KafkaConsumerOptions;

	/**
	 * Enable test mode with optimized timeouts for faster consumer coordination.
	 * Reduces sessionTimeout to 6s and rebalanceTimeout to 10s.
	 *
	 * Use this in integration tests to speed up consumer group coordination.
	 *
	 * @default false
	 */
	testMode?: boolean;

	/**
	 * Longest time in milliseconds that a subscription waits for its consumer group. After it the
	 * subscription fails with `ConsumerJoinTimeoutError`.
	 *
	 * @default 30000 (5000 when `testMode` is enabled)
	 */
	groupJoinTimeoutMs?: number;
}

/**
 * Options for publishing a message
 */
export interface KafkaPublishOptions extends PublishOptions {
	/**
	 * Partition of the message. It has to exist.
	 * @default by the key, or by `createPartitioner` of `producerOptions`
	 */
	partition?: number;
	/**
	 * Time of the message in milliseconds
	 * @default now
	 */
	timestamp?: number;
}

/**
 * A message of `publishBatch()`. With `null` as its payload it is a tombstone, which deletes its key in a
 * compacted topic.
 */
export interface KafkaBatchMessage<TPayload = unknown> extends KafkaPublishOptions {
	payload: TPayload;
}

/**
 * Kafka message metadata
 *
 * The field `metadata` of a received message.
 */
export interface KafkaMessageMetadata {
	/**
	 * Partition the message was received from
	 */
	partition: number;

	/**
	 * Offset of the message in the partition
	 */
	offset: string;

	/**
	 * Size of the message in bytes
	 */
	size?: number;

	/**
	 * Message attributes
	 */
	attributes?: number;
}

/** A received message. The payload `null` is a tombstone. */
export interface KafkaMessage<TPayload = unknown> extends QueueMessage<KafkaMessageMetadata, TPayload> {
	/** In milliseconds */
	timestamp: number;
	metadata: KafkaMessageMetadata;
}

/** A message is no metadata, its field `metadata` is */
type NoMessage<M> = M extends { payload: unknown } ? never : unknown;

/**
 * Type guard to check if metadata is Kafka metadata, for an adapter that is chosen at run time
 */
export function isKafkaMetadata<M>(metadata: M & NoMessage<M>): metadata is M & NoMessage<M> & KafkaMessageMetadata {
	return (
		typeof metadata === "object" &&
		metadata !== null &&
		"partition" in metadata &&
		"offset" in metadata &&
		typeof (metadata as KafkaMessageMetadata).partition === "number" &&
		typeof (metadata as KafkaMessageMetadata).offset === "string"
	);
}

/**
 * Extract Kafka partition from message metadata
 */
export function getKafkaPartition(metadata: KafkaMessageMetadata): number {
	return metadata.partition;
}

/**
 * Extract Kafka offset from message metadata
 */
export function getKafkaOffset(metadata: KafkaMessageMetadata): string {
	return metadata.offset;
}
