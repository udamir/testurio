/**
 * Redis Pub/Sub Adapter
 *
 * Main adapter implementing IMQAdapter for Redis using ioredis.
 */

import type { Redis } from "ioredis";
import {
	type Codec,
	defaultJsonCodec,
	type IMQAdapter,
	type IMQPublisherAdapter,
	type IMQSubscriberAdapter,
	type PublishOptions,
} from "testurio";
import { checkBoolean, checkObject, checkOptions, createError } from "testurio/internal";
import {
	CONNECTION_RULES,
	checkServerAddress,
	closeClient,
	connectClient,
	connectionOptions,
	createClient,
	startError,
} from "../connection";
import { RedisPubSubPublisherAdapter } from "./pubsub.publisher.adapter";
import { RedisPubSubSubscriberAdapter } from "./pubsub.subscriber.adapter";
import type {
	RedisEnvelopeBatchMessage,
	RedisEnvelopeMessage,
	RedisPubSubAdapterConfig,
	RedisPubSubBatchMessage,
	RedisPubSubCheckedConfig,
	RedisPubSubMessage,
	RedisPubSubPublishOptions,
} from "./pubsub.types";

declare module "testurio" {
	interface MQAdapters {
		redis: RedisPubSubAdapter<false, false>;
		"redis patterns": RedisPubSubAdapter<false, true>;
		"redis envelope": RedisPubSubAdapter<true, false>;
		"redis envelope patterns": RedisPubSubAdapter<true, true>;
	}
}

type Message<E> = E extends true ? RedisEnvelopeMessage : RedisPubSubMessage;
type Options<E> = E extends true ? PublishOptions : RedisPubSubPublishOptions;
type BatchMessage<E> = E extends true ? RedisEnvelopeBatchMessage : RedisPubSubBatchMessage;

/**
 * Redis Pub/Sub adapter for testurio MQ components.
 *
 * @example
 * ```typescript
 * import { Publisher, Subscriber } from "testurio";
 * import { RedisPubSubAdapter } from "@testurio/adapter-redis";
 *
 * const adapter = new RedisPubSubAdapter({
 *   host: "localhost",
 *   port: 6379,
 * });
 *
 * const publisher = new Publisher("pub", { adapter });
 * const subscriber = new Subscriber("sub", { adapter });
 * // Topics are subscribed dynamically via subscriber.onMessage("notifications")
 *
 * // For pattern subscriptions
 * const patternAdapter = new RedisPubSubAdapter({
 *   host: "localhost",
 *   port: 6379,
 *   usePatterns: true,
 * });
 * const patternSub = new Subscriber("sub", { adapter: patternAdapter });
 * // Subscribe to patterns via patternSub.onMessage("events:*")
 * ```
 *
 * The type parameters follow from the config. They are only needed for `extends RedisPubSubAdapter<true>`.
 *
 * @template E - The option `envelope`
 * @template P - The option `usePatterns`
 */
export class RedisPubSubAdapter<E extends boolean = false, P extends boolean = false>
	implements IMQAdapter<Message<E>, Options<E>, BatchMessage<E>, undefined>
{
	/** For the compiler only */
	declare readonly patterns?: P extends true ? "glob" : "none";
	/** For the compiler only. The types of private fields are not in the package, and subclasses need this one. */
	protected declare readonly _envelope?: E;
	readonly type = "redis-pubsub";
	private readonly config: RedisPubSubAdapterConfig;
	/** Shared by all publishers */
	private publisherClient?: Promise<Redis>;
	/** All that have not ended, also those that still connect */
	private readonly clients = new Set<Redis>();
	private closing?: Promise<void>;

	constructor(config: RedisPubSubCheckedConfig<E, P> | RedisPubSubAdapterConfig<E, P>) {
		const { connectTimeout, commandTimeout, maxRetriesPerRequest, ...rules } = CONNECTION_RULES;
		checkServerAddress("RedisPubSubAdapter", config, config?.redisOptions);
		checkOptions("RedisPubSubAdapter", config, {
			...rules,
			redisOptions: checkObject,
			usePatterns: checkBoolean,
			envelope: checkBoolean,
		});
		this.config = config;
	}

	/** A client that can be used. When that fails, nothing of it is left. */
	private async connect(): Promise<Redis> {
		const client = createClient(connectionOptions(this.config, this.config.redisOptions));
		this.clients.add(client);
		client.once("end", () => this.clients.delete(client));
		await connectClient(client);
		return client;
	}

	private async publisherConnection(): Promise<Redis> {
		const known = await this.publisherClient?.catch(() => undefined);
		if (known?.status === "end") this.publisherClient = undefined;
		this.publisherClient ??= this.connect();
		const connecting = this.publisherClient;
		try {
			return await connecting;
		} catch (error) {
			// The next one tries again
			if (this.publisherClient === connecting) this.publisherClient = undefined;
			throw error;
		}
	}

	async createPublisher(codec: Codec = defaultJsonCodec): Promise<IMQPublisherAdapter<Options<E>, BatchMessage<E>>> {
		let client: Redis;
		try {
			client = await this.publisherConnection();
		} catch (cause) {
			throw this.startError(cause);
		}
		const adapter = new RedisPubSubPublisherAdapter(client, codec, this.config.envelope);
		await adapter.connect();
		return adapter;
	}

	/** Each subscriber needs a connection of its own, which it closes itself */
	createSubscriber(codec?: Codec): Promise<IMQSubscriberAdapter<Message<E>, undefined>>;
	async createSubscriber(
		codec: Codec = defaultJsonCodec
	): Promise<IMQSubscriberAdapter<RedisEnvelopeMessage | RedisPubSubMessage, undefined>> {
		let client: Redis;
		try {
			client = await this.connect();
		} catch (cause) {
			const { address, reason } = this.startError(cause).details;
			throw createError("ERR_SUBSCRIBE", { reason: `no connection to ${address}: ${reason}` }, { cause });
		}
		const adapter = new RedisPubSubSubscriberAdapter(client, codec, this.config.usePatterns, this.config.envelope);
		await adapter.connect();
		return adapter;
	}

	private startError(cause: unknown) {
		return startError(connectionOptions(this.config, this.config.redisOptions), cause);
	}

	/** End all connections, also those that are still being made. The adapter can be used again afterwards. */
	dispose(): Promise<void> {
		const clients = [...this.clients];
		this.clients.clear();
		this.publisherClient = undefined;
		this.closing = Promise.all([this.closing, ...clients.map(closeClient)]).then(() => {});
		return this.closing;
	}
}
