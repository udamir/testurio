/** What a project shares with its tests. Its declarations must keep every type. */

import { KafkaAdapter } from "@testurio/adapter-kafka";
import { RabbitMQAdapter } from "@testurio/adapter-rabbitmq";
import { RedisPubSubAdapter } from "@testurio/adapter-redis";
import { Publisher, Subscriber, type SubscriberStepBuilder } from "testurio";
import { LateAdapter, MemoryAdapter } from "./memory.js";

export interface Topics {
	"orders.created": { orderId: string };
	users: { name: string } | null;
}

export const kafka = new KafkaAdapter({ brokers: ["localhost:9092"] });
export const rabbit = new RabbitMQAdapter({ url: "amqp://localhost", exchange: "events" });
export const redis = new RedisPubSubAdapter({ host: "localhost", usePatterns: true });
export const memory = new MemoryAdapter();
export const toKafka = new Publisher<Topics>("pub", { adapter: kafka });
export const fromRabbit = new Subscriber<Topics>("sub", { adapter: rabbit });
export const createPublisher = (name: string) => new Publisher<Topics>(name, { adapter: memory });
/** A hook has the type of its message, which has no name of its own */
export const waitForOrder = (sub: SubscriberStepBuilder<Topics, RabbitMQAdapter<"topic">>) =>
	sub.waitMessage("orders.*");
export { LateAdapter, MemoryAdapter };
