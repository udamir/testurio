/**
 * RabbitMQ Adapter
 *
 * Main adapter implementing IMQAdapter for RabbitMQ using amqplib.
 */

import type { ChannelModel } from "amqplib";
import type { Codec, IMQAdapter, IMQPublisherAdapter, IMQSubscriberAdapter, QueueMessage } from "testurio";
import { createError } from "testurio/internal";
import { checkConfig, RabbitMQConnection } from "./rabbitmq.connection";
import { RabbitMQPublisherAdapter } from "./rabbitmq.publisher.adapter";
import { RabbitMQSubscriberAdapter } from "./rabbitmq.subscriber.adapter";
import type { RabbitMQAdapterConfig, RabbitMQBatchMessage, RabbitMQPublishOptions } from "./rabbitmq.types";

/**
 * RabbitMQ adapter for testurio MQ components.
 *
 * @example
 * ```typescript
 * import { Publisher, Subscriber } from "testurio";
 * import { RabbitMQAdapter } from "@testurio/adapter-rabbitmq";
 *
 * const adapter = new RabbitMQAdapter({
 *   url: "amqp://localhost:5672",
 *   exchange: "events",
 *   exchangeType: "topic",
 * });
 *
 * const publisher = new Publisher("pub", { adapter });
 * const subscriber = new Subscriber("sub", { adapter });
 * // Topics are subscribed dynamically via subscriber.onMessage("orders.#")
 * ```
 */
export class RabbitMQAdapter implements IMQAdapter<QueueMessage, RabbitMQPublishOptions, RabbitMQBatchMessage> {
	readonly type = "rabbitmq";
	private readonly config: RabbitMQAdapterConfig;
	/** Shared by all publishers and subscribers */
	private connection?: RabbitMQConnection;
	/** Publishers and subscribers of the connection */
	private adapters: Array<{ close(): Promise<void> }> = [];
	/** Queues that subscribers consume without an exchange */
	private readonly usedQueues = new Set<string>();
	private closing?: Promise<void>;

	constructor(config: RabbitMQAdapterConfig) {
		checkConfig(config);
		this.config = config;
	}

	/** The connection. A new one when there is none, or when the last one was lost. */
	private connect(): RabbitMQConnection {
		if (!this.connection || this.connection.isOver) this.connection = new RabbitMQConnection(this.config);
		return this.connection;
	}

	async createPublisher(codec: Codec): Promise<IMQPublisherAdapter<RabbitMQPublishOptions, RabbitMQBatchMessage>> {
		const connection = this.connect();
		try {
			const { exchange, exchangeType, durable } = this.config;
			return await this.start(
				connection,
				(model) => new RabbitMQPublisherAdapter(model, codec, exchange, exchangeType, durable)
			);
		} catch (cause) {
			const details = { address: connection.address, reason: connection.reasonOf(cause) };
			throw createError("ERR_COMPONENT_START", details, { cause });
		}
	}

	async createSubscriber(codec: Codec): Promise<IMQSubscriberAdapter<QueueMessage>> {
		const connection = this.connect();
		try {
			const { exchange, exchangeType, durable, prefetch, autoAck, queueOptions } = this.config;
			return await this.start(
				connection,
				(model) =>
					new RabbitMQSubscriberAdapter(
						model,
						codec,
						exchange,
						exchangeType,
						durable,
						prefetch,
						autoAck,
						queueOptions,
						this.usedQueues
					)
			);
		} catch (cause) {
			const reason = `no channel at ${connection.address}: ${connection.reasonOf(cause)}`;
			throw createError("ERR_SUBSCRIBE", { reason }, { cause });
		}
	}

	private async start<A extends { connect(): Promise<void>; close(): Promise<void> }>(
		connection: RabbitMQConnection,
		create: (model: ChannelModel) => A
	): Promise<A> {
		const adapter = create(await connection.model);
		this.adapters.push(adapter);
		try {
			await adapter.connect();
		} catch (error) {
			await adapter.close();
			throw error;
		}
		return adapter;
	}

	/** End everything, also a connection that is still being made. The adapter can be used again afterwards. */
	dispose(): Promise<void> {
		const { connection, adapters } = this;
		this.connection = undefined;
		this.adapters = [];
		this.closing = Promise.all([this.closing, close(connection, adapters)]).then(() => {});
		return this.closing;
	}
}

async function close(
	connection: RabbitMQConnection | undefined,
	adapters: Array<{ close(): Promise<void> }>
): Promise<void> {
	await Promise.all(adapters.map((adapter) => adapter.close()));
	await connection?.close();
}
