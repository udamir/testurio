/**
 * The constructor of the RabbitMQ adapter. Its config decides how the names of a subscription are read, so
 * it decides about the type of the adapter as well.
 */

import { RabbitMQAdapter as RabbitMQAdapterClass } from "./rabbitmq.adapter.class";
import type {
	RabbitMQAdapterConfig,
	RabbitMQExchangeConfig,
	RabbitMQMode,
	RabbitMQQueueConfig,
	RabbitMQTopicConfig,
} from "./rabbitmq.types";

declare module "testurio" {
	interface MQAdapters {
		"rabbitmq queue": RabbitMQAdapter<"queue">;
		"rabbitmq topic": RabbitMQAdapter<"topic">;
		"rabbitmq direct": RabbitMQAdapter<"direct">;
		"rabbitmq fanout": RabbitMQAdapter<"fanout">;
		"rabbitmq headers": RabbitMQAdapter<"headers">;
	}
}

/**
 * The mode follows from the config. A type argument is only needed for `extends RabbitMQAdapter<"topic">`.
 *
 * The first three signatures have a second type parameter without a default, which keeps them away from
 * `extends`: the signatures for a base class must all return the same type.
 */
export interface RabbitMQAdapterConstructor {
	new <M extends "queue", _ extends M>(config: RabbitMQQueueConfig): RabbitMQAdapter<"queue">;
	new <M extends "topic", _ extends M>(config: RabbitMQTopicConfig): RabbitMQAdapter<"topic">;
	new <M extends "direct" | "fanout" | "headers", _ extends M>(config: RabbitMQExchangeConfig<M>): RabbitMQAdapter<M>;
	new <M extends RabbitMQMode = RabbitMQMode>(config: RabbitMQAdapterConfig<M>): RabbitMQAdapter<M>;
}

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
export const RabbitMQAdapter: RabbitMQAdapterConstructor = RabbitMQAdapterClass;
export interface RabbitMQAdapter<M extends RabbitMQMode = RabbitMQMode> extends RabbitMQAdapterClass<M> {}
