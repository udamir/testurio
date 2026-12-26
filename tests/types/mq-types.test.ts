/**
 * Types of topics, payloads, options and messages of Publisher and Subscriber. The compiler checks them, here
 * against the sources and in tests/packages against the built packages.
 */

import { KafkaAdapter } from "@testurio/adapter-kafka";
import { RabbitMQAdapter } from "@testurio/adapter-rabbitmq";
import { RedisAdapter, RedisPubSubAdapter } from "@testurio/adapter-redis";
import {
	type DefaultTopics,
	type HookMessage,
	Publisher,
	Subscriber,
	type SubscriberStepBuilder,
	type TestCaseBuilder,
} from "testurio";
import { describe, expectTypeOf, it } from "vitest";
import { z } from "zod";

interface Topics {
	"orders.created": { orderId: string };
	"orders.shipped": { orderId: string; trackingId: string };
	users: { name: string } | null;
}

const kafka = new KafkaAdapter({ brokers: ["localhost:9092"] });
const rabbit = new RabbitMQAdapter({ url: "amqp://localhost" });
const redis = new RedisPubSubAdapter({ host: "localhost" });
const envelope = new RedisPubSubAdapter({ host: "localhost", envelope: true });

const toKafka = new Publisher<Topics>("pub", { adapter: kafka });
const toRabbit = new Publisher<Topics>("pub", { adapter: rabbit });
const toRedis = new Publisher<Topics>("pub", { adapter: redis });
const toEnvelope = new Publisher<Topics>("pub", { adapter: envelope });
const fromKafka = new Subscriber<Topics>("sub", { adapter: kafka });
const fromRabbit = new Subscriber<Topics>("sub", { adapter: rabbit });

const orderId = "7";
const order = { orderId };

/** Never called: only its types count */
function declareSteps(declare: (test: TestCaseBuilder) => void): void {
	expectTypeOf(declare).toBeFunction();
}

describe("Topics and payloads", () => {
	it("T-13: a payload has the type of its topic", () => {
		declareSteps((test) => {
			const pub = test.use(toKafka);
			pub.publish("orders.created", order);
			pub.publish("orders.created", () => order);
			// @ts-expect-error a topic that is not declared
			pub.publish("orders.create", order);
			// @ts-expect-error a wrong payload
			pub.publish("orders.created", { orderId: 1 });
			// @ts-expect-error a wrong payload of a function
			pub.publish("orders.created", () => ({ orderId: 1 }));
			// @ts-expect-error no payload
			pub.publish("orders.created", undefined);
			// @ts-expect-error a topic that is not declared
			pub.publishBatch("orders.create", [{ payload: order }]);
		});
	});

	it("T-13: null only for a topic that declares it", () => {
		declareSteps((test) => {
			const pub = test.use(toKafka);
			pub.publish("users", null, { key: "7" });
			pub.publishBatch("users", [{ payload: null, key: "7" }, { payload: { name: "a" } }]);
			// @ts-expect-error orders.created has no null
			pub.publish("orders.created", null);
			// @ts-expect-error orders.created has no null
			pub.publishBatch("orders.created", [{ payload: null }]);
			const sub = test.use(fromKafka);
			// @ts-expect-error null is not checked
			sub.onMessage("users").assert((message) => message.payload.name);
		});
	});

	it("T-MQ-32: topics are taken from the schema", () => {
		const schema = { orders: z.object({ id: z.number() }), refunds: z.object({ refund: z.string() }) };
		const publisher = new Publisher("pub", { adapter: kafka, schema });
		const subscriber = new Subscriber("sub", { adapter: rabbit, schema });
		declareSteps((test) => {
			test.use(publisher).publish("orders", { id: 1 }, { partition: 1 });
			test.use(publisher).publishBatch("refunds", [{ payload: { refund: "a" }, partition: 1 }]);
			test
				.use(subscriber)
				.onMessage("orders")
				.assert((message) => {
					expectTypeOf(message.payload).toEqualTypeOf<{ id: number }>();
					expectTypeOf(message.topic).toEqualTypeOf<"orders">();
					expectTypeOf(message.metadata.redelivered).toEqualTypeOf<boolean>();
				});
			// @ts-expect-error a wrong payload
			test.use(publisher).publish("orders", { id: "1" });
			// @ts-expect-error a topic without a schema
			test.use(publisher).publish("order", { id: 1 });
			// @ts-expect-error an option of RabbitMQ
			test.use(publisher).publish("orders", { id: 1 }, { routingKey: "a" });
			// @ts-expect-error a topic without a schema
			test.use(subscriber).onMessage("order");
		});
	});

	it("T-MQ-32: a schema for some of the declared topics is enough", () => {
		const schema = { "orders.created": z.object({ orderId: z.string() }) };
		const subscriber = new Subscriber<Topics>("sub", { adapter: kafka, schema });
		declareSteps((test) => {
			test
				.use(subscriber)
				.onMessage("users")
				.assert(({ payload }) => {
					expectTypeOf(payload).toEqualTypeOf<{ name: string } | null>();
				});
			// @ts-expect-error a topic that is not declared
			new Publisher<Topics>("pub", { adapter: kafka, schema: { order: z.string() } });
			// @ts-expect-error a schema of another type
			new Subscriber<Topics>("sub", { adapter: kafka, schema: { "orders.created": z.string() } });
		});
	});

	it("T-MQ-32: without topics every name is allowed, payloads are unknown, and options are still checked", () => {
		const publisher = new Publisher("pub", { adapter: kafka });
		const subscriber = new Subscriber("sub", { adapter: kafka });
		declareSteps((test) => {
			test.use(publisher).publish("anything", { a: 1 }, { partition: 1 });
			test
				.use(subscriber)
				.waitMessage("anything.*")
				.assert((message) => {
					expectTypeOf(message.payload).toEqualTypeOf<unknown>();
					expectTypeOf(message.topic).toEqualTypeOf<string>();
					expectTypeOf(message.metadata.partition).toEqualTypeOf<number>();
				});
			// @ts-expect-error a wrong option
			test.use(publisher).publish("anything", { a: 1 }, { Partition: 1 });
			// @ts-expect-error a wrong field of an entry
			test.use(publisher).publishBatch("anything", [{ value: 1 }]);
		});
	});
});

describe("Names of a Subscriber", () => {
	it("T-13: each hook gets the message of its topic", () => {
		declareSteps((test) => {
			const sub = test.use(fromKafka);
			sub
				.waitMessage("orders.shipped", {
					matcher: ({ payload }) => {
						expectTypeOf(payload).toEqualTypeOf<Topics["orders.shipped"]>();
						return true;
					},
				})
				.transform(({ payload }) => payload.trackingId)
				.assert((id) => expectTypeOf(id).toEqualTypeOf<string>());
			sub.waitMessageFrom(["orders.created", "users"]).assert((message) => {
				expectTypeOf(message.topic).toEqualTypeOf<"orders.created" | "users">();
				return message.topic === "users" ? message.payload === null : message.payload.orderId === orderId;
			});
			sub
				.onMessage("orders.shipped")
				.validate()
				.assert((message) => {
					expectTypeOf(message.topic).toEqualTypeOf<"orders.shipped">();
				});
			// @ts-expect-error a topic that is not declared
			sub.onMessage("orders.create");
			// @ts-expect-error a topic that is not declared
			sub.waitMessage("orders.create");
			// @ts-expect-error a field that the payload does not have
			sub.onMessage("orders.created").assert((message) => message.payload.trackingId);
			// @ts-expect-error a field that the payload does not have
			sub.waitMessage("orders.created", { matcher: (message) => message.payload.trackingId === "" });
			// @ts-expect-error any text is no name
			sub.onMessage("orders".concat(".created"));
		});
	});

	it("T-13: one wrong name in a list is an error", () => {
		const names = ["orders.created", "users"] as const;
		const either: "users" | "user" = Math.random() > 1 ? "user" : "users";
		declareSteps((test) => {
			const sub = test.use(fromKafka);
			sub.waitMessageFrom(names);
			sub.subscribe(names);
			sub.subscribe();
			sub.unsubscribe("users");
			// @ts-expect-error a topic that is not declared
			sub.waitMessageFrom(["user"]);
			// @ts-expect-error the second topic is not declared
			sub.waitMessageFrom(["orders.created", "user"]);
			// @ts-expect-error the second topic is not declared
			sub.subscribe(["orders.created", "user"]);
			// @ts-expect-error the second topic is not declared
			sub.unsubscribe(["orders.created", "user"]);
			// @ts-expect-error a topic that is not declared
			sub.subscribe("user");
			// @ts-expect-error a topic that is not declared
			sub.unsubscribe("user");
			// @ts-expect-error one of both is not declared
			sub.onMessage(either);
		});
	});

	it("T-13: the parameters of subscribe() are those of the adapter", () => {
		declareSteps((test) => {
			test.use(fromKafka).subscribe("users", { fromBeginning: true });
			// @ts-expect-error a wrong name
			test.use(fromKafka).subscribe("users", { fromBegining: true });
			// @ts-expect-error the group belongs to the Subscriber, not to a topic
			test.use(fromKafka).subscribe("users", { groupId: "a" });
			// @ts-expect-error RabbitMQ has no parameters
			test.use(fromRabbit).subscribe("users", { fromBeginning: true });
		});
	});

	it("generic helpers keep their types", () => {
		declareSteps((test) => {
			const pub = test.use(toKafka);
			const sub = test.use(fromKafka);
			const send = <K extends keyof Topics>(topic: K, payload: Topics[K]) => pub.publish(topic, payload, { key: "a" });
			const batch = <K extends keyof Topics>(topic: K, payload: Topics[K]) => pub.publishBatch(topic, [{ payload }]);
			const waitFor = <K extends keyof Topics>(topic: K) => sub.waitMessage(topic);
			const waitForAll = <K extends keyof Topics>(topics: K[]) => sub.waitMessageFrom(topics);
			const anyTopic = (steps: SubscriberStepBuilder<Topics>, topic: keyof Topics) => steps.waitMessage(topic);
			send("users", null);
			batch("users", null);
			anyTopic(test.use(fromRabbit), "users");
			expectTypeOf(waitFor<"users">).toBeFunction();
			expectTypeOf(waitForAll<"users">).toBeFunction();
			// @ts-expect-error a wrong payload
			send("users", { name: 1 });
		});
	});
});

describe("Options of an adapter", () => {
	it("T-13: as an object", () => {
		declareSteps((test) => {
			test.use(toKafka).publish("users", null, { key: "a", headers: { a: "b" }, partition: 1, timestamp: 5 });
			const options = { correlationId: "a", replyTo: "b", expiration: 5, priority: 1 };
			test.use(toRabbit).publish("users", null, { ...options, headers: { n: 1, isLast: true, text: "a" } });
			test.use(toRedis).publish("users", null);
			test.use(toRedis).publish("users", null, {});
			test.use(toEnvelope).publish("users", null, { key: "a", headers: { a: "b" } });

			// @ts-expect-error a wrong name
			test.use(toKafka).publish("users", null, { Key: "a" });
			// @ts-expect-error a wrong value
			test.use(toKafka).publish("users", null, { partition: "1" });
			// @ts-expect-error a number is no header of Kafka
			test.use(toKafka).publish("users", null, { headers: { a: 1 } });
			// @ts-expect-error an option of RabbitMQ
			test.use(toKafka).publish("users", null, { correlationId: "a" });
			// @ts-expect-error a wrong name
			test.use(toRabbit).publish("users", null, { correlationID: "a" });
			// @ts-expect-error a wrong value
			test.use(toRabbit).publish("users", null, { correlationId: 7 });
			// @ts-expect-error a number of milliseconds
			test.use(toRabbit).publish("users", null, { expiration: "1000" });
			// @ts-expect-error a table is no header that can be sent
			test.use(toRabbit).publish("users", null, { headers: { a: {} } });
			// @ts-expect-error a list is no header that can be sent
			test.use(toRabbit).publish("users", null, { headers: { a: ["b"] } });
			// @ts-expect-error an option of Kafka
			test.use(toRabbit).publish("users", null, { partition: 1 });
			// @ts-expect-error Redis has no keys
			test.use(toRedis).publish("users", null, { key: "a" });
			// @ts-expect-error Redis has no headers
			test.use(toRedis).publish("users", null, { headers: { a: "b" } });
			// @ts-expect-error a wrong name
			test.use(toEnvelope).publish("users", null, { Key: "a" });
			// @ts-expect-error an option of RabbitMQ
			test.use(toEnvelope).publish("users", null, { correlationId: "a" });
		});
	});

	it("L4: a header that may be undefined, as other options", () => {
		const tenant: string | undefined = Math.random() > 1 ? "a" : undefined;
		declareSteps((test) => {
			test.use(toKafka).publish("users", null, { headers: { tenant, trace: undefined } });
			test.use(toRabbit).publishBatch("users", [{ payload: null, headers: { tenant, n: 1 } }]);
			test.use(toEnvelope).publish("users", null, () => ({ key: tenant, headers: { tenant } }));

			// @ts-expect-error null is no header
			test.use(toKafka).publish("users", null, { headers: { tenant: null } });
			// @ts-expect-error null is no header
			test.use(toRabbit).publish("users", null, { headers: { tenant: null } });
			// @ts-expect-error null is no header
			test.use(toEnvelope).publish("users", null, { headers: { tenant: null } });
		});
	});

	it("T-13: as a function", () => {
		declareSteps((test) => {
			const known = { key: "a" };
			test.use(toKafka).publish("users", null, () => known);
			test.use(toKafka).publish("users", null, () => (orderId === "7" ? { key: "a" } : { partition: 1 }));
			test.use(toRabbit).publish("users", null, () => ({ correlationId: "a", headers: { n: 1 }, expiration: 5 }));
			test.use(toEnvelope).publish("users", null, () => ({ key: "a" }));

			// @ts-expect-error a wrong name
			test.use(toKafka).publish("users", null, () => ({ Key: "a" }));
			// @ts-expect-error a wrong name next to a right one
			test.use(toKafka).publish("users", null, () => ({ key: "a", header: {} }));
			// @ts-expect-error a wrong value
			test.use(toKafka).publish("users", null, () => ({ key: 1 }));
			// @ts-expect-error a wrong name in one of two results
			test.use(toKafka).publish("users", null, () => (orderId === "7" ? { key: "a" } : { Key: "a" }));
			// @ts-expect-error an option of Kafka
			test.use(toRabbit).publish("users", null, () => ({ partition: 1 }));
			// @ts-expect-error Redis has no headers
			test.use(toRedis).publish("users", null, () => ({ headers: { a: "b" } }));
			// @ts-expect-error a promise is no object of options
			test.use(toKafka).publish("users", null, async () => ({ key: "a" }));
		});
	});

	it("T-13: in a batch, as a list and as a function", () => {
		declareSteps((test) => {
			test.use(toKafka).publishBatch("orders.created", [{ payload: order, key: "a", partition: 1 }]);
			test.use(toKafka).publishBatch("orders.created", () => [{ payload: order, key: "a" }, { payload: order }]);
			test.use(toRabbit).publishBatch("orders.created", [{ payload: order, correlationId: "a" }]);
			test.use(toRedis).publishBatch("orders.created", [{ payload: order }]);
			test.use(toEnvelope).publishBatch("orders.created", [{ payload: order, key: "a" }]);

			// @ts-expect-error an entry without a payload
			test.use(toKafka).publishBatch("orders.created", [{ key: "a" }]);
			// @ts-expect-error a wrong name of the payload
			test.use(toKafka).publishBatch("orders.created", [{ value: order }]);
			// @ts-expect-error a wrong payload
			test.use(toKafka).publishBatch("orders.created", [{ payload: { orderId: 1 } }]);
			// @ts-expect-error a wrong name
			test.use(toKafka).publishBatch("orders.created", [{ payload: order, Key: "a" }]);
			// @ts-expect-error a wrong name
			test.use(toKafka).publishBatch("orders.created", () => [{ payload: order, Key: "a" }]);
			// @ts-expect-error a wrong payload
			test.use(toKafka).publishBatch("orders.created", () => [{ payload: { orderId: 1 } }]);
			// @ts-expect-error the payloads alone
			test.use(toKafka).publishBatch("orders.created", [order]);
			// @ts-expect-error Redis has no keys
			test.use(toRedis).publishBatch("orders.created", [{ payload: order, key: "a" }]);
			// @ts-expect-error a wrong name
			test.use(toEnvelope).publishBatch("orders.created", [{ payload: order, Key: "a" }]);
		});
	});
});

describe("Options of the components", () => {
	it("T-13: wrong options of Publisher and Subscriber", () => {
		declareSteps(() => {
			// @ts-expect-error a wrong name
			new Publisher<Topics>("pub", { adapter: kafka, codecs: 1 });
			// @ts-expect-error a name is no codec
			new Publisher<Topics>("pub", { adapter: kafka, codec: "json" });
			// @ts-expect-error a name is no codec
			new Publisher<Topics, KafkaAdapter>("pub", { adapter: kafka, codec: "json" });
			// @ts-expect-error no adapter
			new Publisher<Topics>("pub", {});
			// @ts-expect-error an adapter for DataSource
			new Publisher<Topics>("pub", { adapter: new RedisAdapter({ host: "localhost" }) });
			// @ts-expect-error an adapter for DataSource
			new Subscriber<Topics>("sub", { adapter: new RedisAdapter({ host: "localhost" }) });
			// @ts-expect-error another adapter than the type says
			new Publisher<Topics, KafkaAdapter>("pub", { adapter: rabbit });
		});
	});

	it("the exported type of a message is the one of a hook", () => {
		expectTypeOf<HookMessage<Topics, KafkaAdapter, "users">["payload"]>().toEqualTypeOf<{ name: string } | null>();
		expectTypeOf<HookMessage<DefaultTopics, KafkaAdapter, "users">["payload"]>().toEqualTypeOf<unknown>();
	});
});
