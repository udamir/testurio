/**
 * The constructor of the RabbitMQ adapter. Its config decides how the names of a subscription are read, so
 * it decides about the type of the adapter as well.
 */

import { RabbitMQAdapter as RabbitMQAdapterClass } from "./rabbitmq.adapter.class";
import type {
	RabbitMQAdapterConfig,
	RabbitMQConnectionConfig,
	RabbitMQExchangeConfig,
	RabbitMQExchangeType,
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
		/** The mode is known at run time, and in each of them a payload belongs to its topic */
		"rabbitmq without fanout": RabbitMQAdapter<"queue" | "topic" | "direct">;
		/** A variable of the type `RabbitMQAdapter`, which may be a fanout exchange */
		rabbitmq: RabbitMQAdapter;
	}
}

/** A type without an exchange always fails */
type NeedsExchange<X, T> = [X] extends [undefined]
	? [Extract<T, string>] extends [never]
		? unknown
		: { exchange: string }
	: unknown;

/**
 * The mode follows from the config. A type argument is only needed for `extends RabbitMQAdapter<"topic">`.
 *
 * The fourth signature is for an exchange that is known at run time, for example from the environment. The first
 * four are not for `extends`, because all signatures for a base class must return the same type: two type
 * parameters without a default keep them away.
 */
export interface RabbitMQAdapterConstructor {
	new <M extends "queue", _ extends M>(config: RabbitMQQueueConfig): RabbitMQAdapter<"queue">;
	new <M extends "topic", _ extends M>(config: RabbitMQTopicConfig): RabbitMQAdapter<"topic">;
	new <M extends RabbitMQExchangeType, _ extends M>(config: RabbitMQExchangeConfig<M>): RabbitMQAdapter<M>;
	new <
		_M,
		_ extends _M,
		X extends string | undefined = undefined,
		T extends RabbitMQExchangeType | undefined = undefined,
	>(
		config: RabbitMQConnectionConfig & { exchange?: X; exchangeType?: T } & NeedsExchange<X, T>
	): RabbitMQAdapter<"queue" | "topic" | NonNullable<T>>;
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
