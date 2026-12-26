/**
 * Types of topics, payloads and messages of Publisher and Subscriber. Checked by the compiler.
 */

import type { KafkaMessageMetadata } from "@testurio/adapter-kafka";
import { KafkaAdapter } from "@testurio/adapter-kafka";
import { RabbitMQAdapter } from "@testurio/adapter-rabbitmq";
import { RedisPubSubAdapter } from "@testurio/adapter-redis";
import {
	type IMQAdapter,
	Publisher,
	type QueueMessage,
	Subscriber,
	type SubscriberStepBuilder,
	type TestCaseBuilder,
} from "testurio";
import { describe, expectTypeOf, it } from "vitest";
import { z } from "zod";
import { createFakeMQAdapter } from "../mocks/fakeMQAdapter";

interface Topics {
	orders: { id: number };
	refunds: { refund: string };
}

const adapter = createFakeMQAdapter();
const kafka = new KafkaAdapter({ brokers: ["localhost:9092"] });

/** Never called: only its types count */
function declareSteps(declare: (test: TestCaseBuilder) => void): void {
	expectTypeOf(declare).toBeFunction();
}

function checkTopics(sub: SubscriberStepBuilder<Topics, QueueMessage>): void {
	sub.onMessage("orders").assert((message) => {
		expectTypeOf(message.payload).toEqualTypeOf<{ id: number }>();
		expectTypeOf(message.topic).toEqualTypeOf<string>();
	});
	sub
		.waitMessage("refunds", {
			matcher: (message) => {
				expectTypeOf(message.payload).toEqualTypeOf<{ refund: string }>();
				return true;
			},
		})
		.assert((message) => expectTypeOf(message.payload.refund).toEqualTypeOf<string>());
	sub.waitMessageFrom(["orders", "refunds"]).assert((message) => {
		expectTypeOf(message.payload).toEqualTypeOf<{ id: number } | { refund: string }>();
	});
	sub
		.onMessage("orders")
		.transform(({ payload }) => payload.id)
		.assert((id) => expectTypeOf(id).toEqualTypeOf<number>());
	// @ts-expect-error a topic that is not declared
	sub.onMessage("order");
	// @ts-expect-error a topic that is not declared
	sub.waitMessageFrom(["orders", "order"]);
	// @ts-expect-error a field that the payload does not have
	sub.onMessage("orders").assert((message) => message.payload.refund);
}

describe("Types of message queue components", () => {
	it("T-MQ-32: payloads have the type of their topic", () => {
		const subscriber = new Subscriber<Topics>("sub", { adapter: kafka });
		const publisher = new Publisher<Topics>("pub", { adapter: kafka });
		declareSteps((test) => {
			checkTopics(test.use(subscriber));
			test.use(publisher).publish("orders", { id: 1 });
			// @ts-expect-error a wrong payload
			test.use(publisher).publish("orders", { id: "1" });
			// @ts-expect-error a topic that is not declared
			test.use(publisher).publish("order", { id: 1 });
		});
	});

	it("T-MQ-32: payloads are typed with every adapter", () => {
		const rabbit = new RabbitMQAdapter({ url: "amqp://localhost" });
		const redis = new RedisPubSubAdapter({ host: "localhost" });
		const schema = { orders: z.object({ id: z.number() }), refunds: z.object({ refund: z.string() }) };
		declareSteps((test) => {
			checkTopics(test.use(new Subscriber<Topics>("rabbit", { adapter: rabbit })));
			checkTopics(test.use(new Subscriber<Topics>("redis", { adapter: redis })));
			checkTopics(test.use(new Subscriber("rabbit", { adapter: rabbit, schema })));
			checkTopics(test.use(new Subscriber("redis", { adapter: redis, schema })));
		});
	});

	it("T-MQ-32: topics are taken from the schema", () => {
		const schema = { orders: z.object({ id: z.number() }), refunds: z.object({ refund: z.string() }) };
		const subscriber = new Subscriber("sub", { adapter: kafka, schema });
		const publisher = new Publisher("pub", { adapter, schema });
		declareSteps((test) => {
			checkTopics(test.use(subscriber));
			test.use(publisher).publish("orders", { id: 1 }, { key: "k" });
			// @ts-expect-error a wrong payload
			test.use(publisher).publish("orders", { id: "1" });
			// @ts-expect-error a topic without a schema
			test.use(publisher).publish("order", { id: 1 });
		});
	});

	it("T-MQ-32: a schema for some of the declared topics is enough", () => {
		const schema = { orders: z.object({ id: z.number() }) };
		const subscriber = new Subscriber<Topics>("sub", { adapter: kafka, schema });
		declareSteps((test) => checkTopics(test.use(subscriber)));
	});

	it("T-MQ-32: without topics every name is allowed and payloads are unknown", () => {
		const subscriber = new Subscriber("sub", { adapter });
		declareSteps((test) => {
			test
				.use(subscriber)
				.waitMessage("anything", { matcher: ({ payload }) => payload !== undefined })
				.assert((message) => {
					expectTypeOf(message.payload).toEqualTypeOf<unknown>();
					expectTypeOf(message.timestamp).toEqualTypeOf<number>();
				});
		});
	});

	it("T-MQ-32: the message of the adapter keeps its other fields", () => {
		const kafkaWithMetadata = createFakeMQAdapter() as IMQAdapter as IMQAdapter<QueueMessage<KafkaMessageMetadata>>;
		const subscriber = new Subscriber<Topics, QueueMessage<KafkaMessageMetadata>>("sub", {
			adapter: kafkaWithMetadata,
		});
		declareSteps((test) => {
			test
				.use(subscriber)
				.onMessage("orders")
				.assert(({ payload, metadata }) => {
					expectTypeOf(payload.id).toEqualTypeOf<number>();
					expectTypeOf(metadata).toEqualTypeOf<KafkaMessageMetadata | undefined>();
				});
		});
	});

	it("the options of the adapter are checked, as values, in a batch and as a function", () => {
		const rabbit = new RabbitMQAdapter({ url: "amqp://localhost" });
		const redis = new RedisPubSubAdapter({ host: "localhost", envelope: true });
		const toKafka = new Publisher("kafka", { adapter: kafka });
		const toRabbit = new Publisher("rabbit", { adapter: rabbit });
		const toRedis = new Publisher("redis", { adapter: redis });
		declareSteps((test) => {
			test.use(toKafka).publish("orders", null, { key: "a", partition: 1, timestamp: 5 });
			test.use(toKafka).publishBatch("orders", [{ payload: null, partition: 1 }]);
			test.use(toRabbit).publish("orders", 1, () => ({ correlationId: "a", headers: { n: 1 }, expiration: 5 }));
			test.use(toRedis).publish("orders", 1, { key: "a" });

			// @ts-expect-error a wrong name
			test.use(toKafka).publish("orders", 1, { Key: "a" });
			// @ts-expect-error a text is no partition
			test.use(toKafka).publish("orders", 1, () => ({ partition: "1" }));
			// @ts-expect-error an entry without a payload
			test.use(toKafka).publishBatch("orders", [{ key: "a" }]);
			// @ts-expect-error an option of RabbitMQ
			test.use(toKafka).publish("orders", 1, { correlationId: "a" });
			// @ts-expect-error a number of milliseconds
			test.use(toRabbit).publish("orders", 1, { expiration: "1000" });
			// @ts-expect-error a table is no header that can be sent
			test.use(toRabbit).publish("orders", 1, { headers: { a: {} } });
			// @ts-expect-error a wrong name
			test.use(toRedis).publishBatch("orders", [{ payload: 1, Key: "a" }]);
		});
	});
});
