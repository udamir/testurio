/**
 * @testurio/adapter-rabbitmq
 *
 * RabbitMQ adapter for testurio Publisher/Subscriber components.
 *
 * @example
 * ```typescript
 * import { Publisher, Subscriber, testCase } from "testurio";
 * import { RabbitMQAdapter } from "@testurio/adapter-rabbitmq";
 *
 * // Create adapter with RabbitMQ configuration
 * const adapter = new RabbitMQAdapter({
 *   url: "amqp://localhost:5672",
 *   exchange: "events",
 *   exchangeType: "topic",
 * });
 *
 * // Use with Publisher
 * const publisher = new Publisher("pub", { adapter });
 *
 * // Use with Subscriber (topic patterns supported)
 * const subscriber = new Subscriber("sub", { adapter });
 *
 * const tc = testCase("order is announced", (test) => {
 *   test.use(publisher).publish("orders.created", { orderId: "123" });
 *   test.use(subscriber).waitMessage("orders.#").assert((message) => message.topic === "orders.created");
 * });
 * ```
 *
 * @packageDocumentation
 */

// Main adapter
export { RabbitMQAdapter, type RabbitMQAdapterConstructor } from "./rabbitmq.adapter";

// Individual adapters (for advanced use cases)
export { RabbitMQPublisherAdapter } from "./rabbitmq.publisher.adapter";
export { RabbitMQSubscriberAdapter } from "./rabbitmq.subscriber.adapter";

// Types
export type {
	RabbitMQAdapterConfig,
	RabbitMQAnyConfig,
	RabbitMQBatchMessage,
	RabbitMQConnectionConfig,
	RabbitMQDeath,
	RabbitMQExchangeConfig,
	RabbitMQExchangeType,
	RabbitMQHeaders,
	RabbitMQHeaderValue,
	RabbitMQMessage,
	RabbitMQMessageMetadata,
	RabbitMQMode,
	RabbitMQPatterns,
	RabbitMQPublishOptions,
	RabbitMQQueueConfig,
	RabbitMQTopicConfig,
} from "./rabbitmq.types";

// Type guards and utilities
export { getDeliveryTag, getRoutingKey, isRabbitMQMetadata, isRedelivered } from "./rabbitmq.types";
