/**
 * A project without `strict`, which is the default of TypeScript 5.9. The compiler does not look for null there, but
 * names, options and patterns are checked. Types with nothing but optional fields need care, see `IsUnknown`.
 */

import { isKafkaMetadata, KafkaAdapter } from "@testurio/adapter-kafka";
import { RabbitMQAdapter } from "@testurio/adapter-rabbitmq";
import { RedisPubSubAdapter } from "@testurio/adapter-redis";
import type { GrpcUnaryProtocol } from "@testurio/protocol-grpc";
import { type Client, Publisher, Subscriber, type TestCaseBuilder } from "testurio";

interface Topics {
	"orders.created": { orderId: string };
	users: { name: string } | null;
}
/** Every field is optional, as in types from a .proto file */
interface Service {
	getUser: { request: { payload: { id?: string } }; response: { payload: { name?: string } } };
	/** Messages without fields */
	ping: { request: { payload: Record<never, never> }; response: { payload: Record<never, never> } };
}
const url = "amqp://localhost";
const host = "localhost";
const kafka = new KafkaAdapter({ brokers: ["localhost:9092"] });
const topic = new RabbitMQAdapter({ url, exchange: "events" });
const patterns = new RedisPubSubAdapter({ host, usePatterns: true });
const user = { name: "Ann" };
const order = { orderId: "1" };

export function publish(test: TestCaseBuilder, isKeyed: boolean): void {
	const toKafka = test.use(new Publisher<Topics>("pub", { adapter: kafka }));
	toKafka.publish("users", user, { key: "1", partition: 1 });
	toKafka.publish("users", null, () => (isKeyed ? { key: "1" } : undefined));
	toKafka.publishBatch("orders.created", [{ payload: order, key: "1" }, { payload: order }]);
	test.use(new Publisher("pub", { adapter: kafka })).publish("anything", user, { key: "1" });
	test.use(new Publisher<Topics, KafkaAdapter>("pub", { adapter: kafka })).publish("users", user, { key: "1" });
	for (const adapter of [new RabbitMQAdapter({ url }), topic]) {
		test.use(new Publisher<Topics>("pub", { adapter })).publish("users", user, { correlationId: "1" });
	}
	const fanout = new RabbitMQAdapter({ url, exchange: "events", exchangeType: "fanout" });
	test.use(new Publisher<Topics>("pub", { adapter: fanout })).publish("users", user, { priority: 1 });
	const envelope = new RedisPubSubAdapter({ host, envelope: true });
	test.use(new Publisher<Topics>("pub", { adapter: envelope })).publish("users", user, { key: "1" });
	for (const options of [{ key: "1" }, { partition: 1 }, {}]) {
		toKafka.publish("users", user, options);
		toKafka.publish("users", user, () => options);
	}
	for (const batch of [[{ payload: user, key: "1" }], [{ payload: user, partition: 1 }]]) {
		toKafka.publishBatch("users", batch);
	}

	// @ts-expect-error a wrong name
	toKafka.publish("users", user, { Key: "1" });
	// @ts-expect-error a wrong name in one row
	for (const options of [{ key: "1" }, { Key: "1" }]) toKafka.publish("users", user, options);
	for (const batch of [[{ payload: user, key: "1" }], [{ payload: user, Key: "1" }]]) {
		// @ts-expect-error a wrong name in one row
		toKafka.publishBatch("users", batch);
	}
	// @ts-expect-error a wrong name in a function
	toKafka.publish("users", user, () => ({ key: "1", Partition: 1 }));
	// @ts-expect-error a wrong name in a batch
	toKafka.publishBatch("users", [{ payload: user, Key: "1" }]);
	// @ts-expect-error a wrong value
	toKafka.publish("users", user, { partition: "1" });
	// @ts-expect-error a wrong payload
	toKafka.publish("users", { name: 1 });
	// @ts-expect-error an option of Kafka
	test.use(new Publisher<Topics>("pub", { adapter: topic })).publish("users", user, { partition: 1 });
	// @ts-expect-error Redis has no keys
	test.use(new Publisher<Topics>("pub", { adapter: patterns })).publish("users", user, { key: "1" });
	// @ts-expect-error a type without an exchange
	new RabbitMQAdapter({ url, exchangeType: "fanout" });
	// @ts-expect-error the type says that there is an envelope
	new RedisPubSubAdapter<true>({ host });
}

export function subscribe(test: TestCaseBuilder): void {
	const fromKafka = test.use(new Subscriber<Topics>("sub", { adapter: kafka }));
	fromKafka.subscribe("users", { fromBeginning: true });
	fromKafka.onMessage("users").assert(({ payload, metadata }) => payload.name === "Ann" && metadata.partition === 1);
	const fromTopic = test.use(new Subscriber<Topics>("sub", { adapter: topic }));
	fromTopic.onMessage("orders.*").assert(({ payload, metadata }) => payload.orderId === "1" && metadata.redelivered);
	const fromPatterns = test.use(new Subscriber<Topics>("sub", { adapter: patterns }));
	fromPatterns.onMessage("orders.*").assert(({ payload, metadata }) => payload.orderId === metadata.channel);

	// @ts-expect-error a wrong topic
	fromKafka.onMessage("user");
	// @ts-expect-error a pattern on Kafka
	fromKafka.onMessage("orders.*");
	// @ts-expect-error a wrong name
	fromKafka.subscribe("users", { fromBegining: true });
	// @ts-expect-error a field that the payload does not have
	fromTopic.onMessage("orders.*").assert(({ payload }) => payload.name);
	// @ts-expect-error a field of Kafka
	fromTopic.onMessage("users").assert(({ metadata }) => metadata.partition);
	// @ts-expect-error a message, not its metadata
	fromKafka.onMessage("users").assert((message) => isKafkaMetadata(message));
}

export function call(test: TestCaseBuilder, client: Client<GrpcUnaryProtocol<Service>>): void {
	const steps = test.use(client);
	steps.request("getUser", { payload: { id: "1" }, timeout: 500 });
	steps.onResponse("getUser").assert((response) => response.payload.name === "Ann" && response.code === 0);
	steps.onResponse("ping").assert((response) => response.code === 0);
	// @ts-expect-error a field that an empty message does not have
	steps.onResponse("ping").assert((response) => response.payload.name === "Ann");
	// @ts-expect-error a wrong name
	steps.request("getUser", { payload: { ids: "1" } });
	// @ts-expect-error a wrong name
	steps.onResponse("getUser").assert((response) => response.payload.names === "Ann");
}
