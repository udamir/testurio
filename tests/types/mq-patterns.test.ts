/**
 * Patterns as names of a Subscriber: which topics and payloads their messages have for the compiler. The tests
 * T-20 of RabbitMQ and Redis send the same names to a broker.
 */

import { KafkaAdapter } from "@testurio/adapter-kafka";
import { RabbitMQAdapter } from "@testurio/adapter-rabbitmq";
import { RedisPubSubAdapter } from "@testurio/adapter-redis";
import { Publisher, Subscriber, type TestCaseBuilder } from "testurio";
import { describe, expectTypeOf, it } from "vitest";
import { z } from "zod";

interface Shop {
	"shop.eu.orders.created": 1;
	"shop.us.orders.created": 2;
	"shop.us.orders": 3;
	orders: 4;
}

interface Channels {
	"events:user:1": 1;
	"events:order:2": 2;
	other: 3;
}

const url = "amqp://localhost";
const host = "localhost";
const kafka = new KafkaAdapter({ brokers: ["localhost:9092"] });
const topic = new RabbitMQAdapter({ url, exchange: "events" });
const patterns = new RedisPubSubAdapter({ host, usePatterns: true });

/** Never called: only its types count */
function declareSteps(declare: (test: TestCaseBuilder) => void): void {
	expectTypeOf(declare).toBeFunction();
}

describe("Patterns of RabbitMQ", () => {
	it("T-19: * is one word, # any number of words", () => {
		const subscriber = new Subscriber<Shop>("sub", { adapter: topic });
		declareSteps((test) => {
			const sub = test.use(subscriber);
			sub.onMessage("shop.*.orders.created").assert(({ payload }) => expectTypeOf(payload).toEqualTypeOf<1 | 2>());
			sub.onMessage("shop.#").assert(({ payload }) => expectTypeOf(payload).toEqualTypeOf<1 | 2 | 3>());
			sub.onMessage("#.created").assert(({ payload }) => expectTypeOf(payload).toEqualTypeOf<1 | 2>());
			sub.onMessage("shop.#.orders").assert(({ payload }) => expectTypeOf(payload).toEqualTypeOf<3>());
			sub.onMessage("shop.us.orders.#").assert(({ payload }) => expectTypeOf(payload).toEqualTypeOf<2 | 3>());
			sub.onMessage("orders.#").assert(({ payload }) => expectTypeOf(payload).toEqualTypeOf<4>());
			sub.onMessage("#.orders.#").assert(({ payload }) => expectTypeOf(payload).toEqualTypeOf<1 | 2 | 3 | 4>());
			sub.onMessage("*").assert(({ payload }) => expectTypeOf(payload).toEqualTypeOf<4>());
			sub.onMessage("#").assert(({ payload }) => expectTypeOf(payload).toEqualTypeOf<1 | 2 | 3 | 4>());
			sub.onMessage("*.*.orders").assert((message) => {
				expectTypeOf(message.topic).toEqualTypeOf<"shop.us.orders">();
				expectTypeOf(message.metadata.routingKey).toEqualTypeOf<string>();
			});
			// @ts-expect-error one word too few
			sub.onMessage("shop.*");
			// @ts-expect-error a star is a whole word
			sub.onMessage("shop.*s.orders");
			// @ts-expect-error no topic begins with it
			sub.onMessage("shops.#");
			// @ts-expect-error a pattern of Redis
			sub.onMessage("orde[rs]*");
		});
	});

	it("T-19: message.topic tells the payload, also for several names", () => {
		const subscriber = new Subscriber<Shop>("sub", { adapter: topic });
		declareSteps((test) => {
			const sub = test.use(subscriber);
			sub.waitMessage("shop.us.#").assert((message) => {
				if (message.topic === "shop.us.orders") expectTypeOf(message.payload).toEqualTypeOf<3>();
				else expectTypeOf(message.payload).toEqualTypeOf<2>();
				// @ts-expect-error the pattern never gives this topic
				return message.topic === "orders";
			});
			sub.waitMessageFrom(["orders", "shop.eu.#"]).assert(({ topic, payload }) => {
				expectTypeOf(topic).toEqualTypeOf<"orders" | "shop.eu.orders.created">();
				expectTypeOf(payload).toEqualTypeOf<1 | 4>();
			});
			sub.subscribe(["orders", "shop.#"]);
			sub.unsubscribe("shop.#");
			// @ts-expect-error the pattern has no topic
			sub.waitMessageFrom(["shop.#", "user.#"]);
			// @ts-expect-error the pattern has no topic
			sub.unsubscribe("user.#");
			// @ts-expect-error a pattern is no topic to publish to
			test.use(new Publisher<Shop>("pub", { adapter: topic })).publish("shop.#", 1);
		});
	});

	it("T-19: a pattern as an entry, and families of topics", () => {
		interface Topics {
			"orders.created": { id: 1 };
			"orders.*": { any: true };
			"bills.#": { bill: 1 };
			[tenant: `tenant.${string}`]: { tenant: string };
		}
		const publisher = new Publisher<Topics>("pub", { adapter: topic });
		const subscriber = new Subscriber<Topics>("sub", { adapter: topic });
		declareSteps((test) => {
			const sub = test.use(subscriber);
			sub.onMessage("orders.created").assert(({ payload }) => expectTypeOf(payload).toEqualTypeOf<{ id: 1 }>());
			sub.onMessage("orders.*").assert(({ topic, payload }) => {
				expectTypeOf(topic).toEqualTypeOf<`orders.${string}`>();
				expectTypeOf(payload).toEqualTypeOf<{ id: 1 } | { any: true }>();
			});
			sub.onMessage("bills.#").assert(({ topic }) => {
				// # is also no word
				expectTypeOf(topic).toEqualTypeOf<"bills" | `bills.${string}`>();
			});
			sub.onMessage("tenant.7").assert((message) => {
				expectTypeOf(message.topic).toEqualTypeOf<"tenant.7">();
				expectTypeOf(message.payload).toEqualTypeOf<{ tenant: string }>();
			});
			sub.onMessage("tenant.*").assert(({ topic, payload }) => {
				expectTypeOf(topic).toEqualTypeOf<`tenant.${string}`>();
				expectTypeOf(payload).toEqualTypeOf<{ tenant: string }>();
			});
			const pub = test.use(publisher);
			pub.publish("orders.created", { id: 1 });
			pub.publish("tenant.8", { tenant: "8" });
			// @ts-expect-error an entry that is a pattern
			pub.publish("orders.*", { any: true });
			// @ts-expect-error an entry that is a pattern
			pub.publishBatch("orders.*", [{ payload: { any: true } }]);
			// @ts-expect-error not of the family
			pub.publish("tenan.8", { tenant: "8" });
		});
	});

	it("T-19: a fanout or headers exchange gives every message to every name", () => {
		declareSteps((test) => {
			for (const exchangeType of ["fanout", "headers"] as const) {
				const adapter = new RabbitMQAdapter({ url, exchange: "events", exchangeType });
				const sub = test.use(new Subscriber<Shop, typeof adapter>("sub", { adapter }));
				sub.onMessage("orders").assert((message) => {
					expectTypeOf(message.topic).toEqualTypeOf<string>();
					expectTypeOf(message.payload).toEqualTypeOf<1 | 2 | 3 | 4>();
				});
				// @ts-expect-error a topic that is not declared
				sub.onMessage("order");
				// @ts-expect-error a pattern is only a name there
				sub.onMessage("shop.#");
			}
		});
	});

	it("T-19: no patterns without an exchange and with a direct one", () => {
		const queues = new Subscriber<Shop>("sub", { adapter: new RabbitMQAdapter({ url }) });
		const adapter = new RabbitMQAdapter({ url, exchange: "events", exchangeType: "direct" });
		const direct = new Subscriber<Shop>("sub", { adapter });
		declareSteps((test) => {
			test
				.use(queues)
				.onMessage("orders")
				.assert(({ payload }) => expectTypeOf(payload).toEqualTypeOf<4>());
			test
				.use(direct)
				.onMessage("orders")
				.assert(({ payload }) => expectTypeOf(payload).toEqualTypeOf<4>());
			// @ts-expect-error a queue
			test.use(queues).onMessage("shop.#");
			// @ts-expect-error a direct exchange
			test.use(direct).onMessage("shop.#");
		});
	});

	it("T-19: topics of a schema", () => {
		const schema = { "orders.created": z.object({ id: z.number() }), "orders.*": z.object({ any: z.boolean() }) };
		const subscriber = new Subscriber("sub", { adapter: topic, schema });
		declareSteps((test) => {
			test
				.use(subscriber)
				.onMessage("orders.*")
				.validate()
				.assert(({ payload }) => {
					expectTypeOf(payload).toEqualTypeOf<{ id: number } | { any: boolean }>();
				});
			// @ts-expect-error a name without a schema
			test.use(subscriber).onMessage("order.*");
		});
	});
});

describe("Patterns of Redis", () => {
	it("T-19: with usePatterns", () => {
		const subscriber = new Subscriber<Channels>("sub", { adapter: patterns });
		declareSteps((test) => {
			const sub = test.use(subscriber);
			sub.onMessage("events:*").assert(({ topic, payload }) => {
				expectTypeOf(topic).toEqualTypeOf<"events:user:1" | "events:order:2">();
				expectTypeOf(payload).toEqualTypeOf<1 | 2>();
			});
			sub.onMessage("events:*:2").assert(({ payload }) => expectTypeOf(payload).toEqualTypeOf<2>());
			sub.onMessage("events:user:?").assert(({ payload }) => expectTypeOf(payload).toEqualTypeOf<1>());
			sub.onMessage("*").assert(({ payload }) => expectTypeOf(payload).toEqualTypeOf<1 | 2 | 3>());
			// N6: ? is one character, neither none nor two
			sub.onMessage("?ther").assert(({ payload }) => expectTypeOf(payload).toEqualTypeOf<3>());
			sub.onMessage("ot??r").assert(({ payload }) => expectTypeOf(payload).toEqualTypeOf<3>());
			// @ts-expect-error one character too many
			sub.onMessage("other?");
			// @ts-expect-error one character too few
			sub.onMessage("ot?r");
			// @ts-expect-error two characters are not one
			sub.onMessage("events:?:1");
			// The compiler does not read a set of characters, so it is any topic
			sub.onMessage("events:[uo]*").assert(({ payload }) => expectTypeOf(payload).toEqualTypeOf<1 | 2 | 3>());
			// @ts-expect-error no channel begins with it
			sub.onMessage("event:*");
			// @ts-expect-error a pattern of RabbitMQ
			sub.onMessage("events.#");
			// @ts-expect-error a pattern is no channel to publish to
			test.use(new Publisher<Channels>("pub", { adapter: patterns })).publish("events:*", 1);
		});
	});

	it("T-19: a family of channels", () => {
		interface Tenants {
			[channel: `tenant:${string}`]: { tenant: string };
			other: 1;
		}
		const subscriber = new Subscriber<Tenants>("sub", { adapter: patterns });
		declareSteps((test) => {
			for (const pattern of ["tenant:*", "tenant:7:*", "tenant:?", "tenant:7?"] as const) {
				test
					.use(subscriber)
					.onMessage(pattern)
					.assert(({ payload }) => {
						expectTypeOf(payload).toEqualTypeOf<{ tenant: string }>();
					});
			}
			// @ts-expect-error not of the family
			test.use(subscriber).onMessage("tenants:*");
		});
	});

	it("N6: a family that has a topic of the length of the pattern", () => {
		const subscriber = new Subscriber<Record<`job:${string}:${string}`, 1>>("sub", { adapter: patterns });
		declareSteps((test) => {
			// "job::" is of the family
			test.use(subscriber).onMessage("job:?");
			test.use(subscriber).onMessage("job:??");
		});
	});

	it("T-19: not without usePatterns", () => {
		const subscriber = new Subscriber<Channels>("sub", { adapter: new RedisPubSubAdapter({ host }) });
		declareSteps((test) => {
			// @ts-expect-error usePatterns is not set
			test.use(subscriber).onMessage("events:*");
		});
	});
});

describe("Patterns of Kafka", () => {
	it("T-19: there are none", () => {
		const subscriber = new Subscriber<Shop>("sub", { adapter: kafka });
		declareSteps((test) => {
			// @ts-expect-error a pattern
			test.use(subscriber).onMessage("shop.#");
			// @ts-expect-error a pattern in a list
			test.use(subscriber).waitMessageFrom(["orders", "shop.*"]);
		});
	});
});
