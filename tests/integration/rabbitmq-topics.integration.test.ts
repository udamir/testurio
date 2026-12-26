/**
 * RabbitMQ: which hooks get a message, for each type of exchange.
 */

import { RabbitMQAdapter, type RabbitMQAdapterConfig, type RabbitMQMessage } from "@testurio/adapter-rabbitmq";
import {
	type DefaultTopics,
	type HookMessage,
	Publisher,
	Subscriber,
	type SubscriberStepBuilder,
	scenario,
	testCase,
} from "testurio";
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import { getRabbitMQConfig, isRabbitMQAvailable } from "../containers";
import { errorOf } from "../helpers/clean-end";
import { Probe } from "../helpers/probe-component";
import { RabbitClient, uniq } from "../helpers/rabbit-client";

type ExchangeType = NonNullable<RabbitMQAdapterConfig["exchangeType"]>;

interface Case {
	exchangeType: ExchangeType;
	hooks: string[];
	/** Names of subscribe(). Without them the Subscriber does it for the hooks. */
	subscribe?: string[];
	/** Routing keys of the messages that another program sends */
	send: string[];
	payload?: unknown;
	schema?: Record<string, z.ZodType>;
	/** Further steps after the messages */
	steps?: (sub: SubscriberStepBuilder<DefaultTopics, RabbitMQAdapter<ExchangeType>>) => void;
}

type RabbitSubscriber = Subscriber<DefaultTopics, RabbitMQAdapter<ExchangeType>>;

describe.skipIf(!isRabbitMQAvailable())("Topics of RabbitMQ", () => {
	/** Another program at the broker */
	let system: RabbitClient;

	beforeAll(async () => {
		system = await RabbitClient.connect();
	});
	afterAll(() => system.close());

	/** Runs a test case with a hook for each name. Returns what the hooks got, in the order of their names. */
	async function deliver({ exchangeType, hooks, subscribe, send, payload = { n: 1 }, schema, steps }: Case) {
		const exchange = uniq(exchangeType);
		const adapter = new RabbitMQAdapter({ url: getRabbitMQConfig().amqpUrl, exchange, exchangeType });
		const subscriber: RabbitSubscriber = new Subscriber("sub", { adapter, autoSubscribe: !subscribe, schema });
		const probe = new Probe("p");
		const got: RabbitMQMessage[] = [];
		const byHook: string[] = [];
		let handled = 0;
		// Everybody gets the last message, whatever the test case has subscribed to
		const isLast = (message: RabbitMQMessage) => message.headers?.last === "true";
		const ignoresKeys = exchangeType === "fanout" || exchangeType === "headers";
		const lastName = ignoresKeys ? hooks[0] : "last";
		const body = Buffer.from(JSON.stringify(payload));
		const result = await scenario({ name: "s", components: [subscriber, probe] }).run(
			testCase("t", (test) => {
				const sub = test.use(subscriber);
				for (const name of hooks) {
					sub.onMessage(name, { matcher: (message) => !isLast(message) }).assert((message) => {
						got.push(message);
						byHook.push(`${name}: ${message.topic}`);
						return true;
					});
				}
				sub.onMessage(lastName, { matcher: isLast }).assert(() => ++handled);
				if (subscribe) sub.subscribe([...subscribe, ...(subscribe.includes(lastName) ? [] : [lastName])]);
				test.use(probe).run("another program sends", async () => {
					for (const key of send) system.channel.publish(exchange, key, body);
				});
				steps?.(sub);
				test.use(probe).run("and something at the end", async () => {
					system.channel.publish(exchange, ignoresKeys ? "" : lastName, body, { headers: { last: "true" } });
					await expect.poll(() => handled).toBe(1);
				});
			})
		);
		await system.channel.deleteExchange(exchange);
		return { got, byHook: byHook.toSorted(), result, error: errorOf(result) };
	}

	const names = ["orders.*", "orders.created", "#"];
	const orders = [
		[0, 1, 2],
		[0, 2, 1],
		[1, 0, 2],
		[1, 2, 0],
		[2, 0, 1],
		[2, 1, 0],
	].map((order) => order.map((index) => names[index]));

	it.each(orders)("T-01: hooks %s, %s and %s each get one message with its real topic", async (...hooks) => {
		const { got, byHook, error } = await deliver({ exchangeType: "topic", hooks, send: ["orders.created"] });
		expect(error).toBe("");
		expect(byHook).toEqual(["#: orders.created", "orders.*: orders.created", "orders.created: orders.created"]);
		for (const message of got) {
			expect(message.payload).toEqual({ n: 1 });
			expect(message.metadata).toMatchObject({ routingKey: "orders.created", subscriptionPattern: hooks[0] });
		}
	});

	it("T-01: one wait step gets the message, the other one times out", async () => {
		const { byHook, result, error } = await deliver({
			exchangeType: "topic",
			hooks: ["orders.*"],
			send: ["orders.created"],
			steps: (sub) => {
				sub.waitMessage("orders.*").assert(({ topic }) => topic === "orders.created");
				sub.waitMessage("orders.created").timeout(300);
			},
		});
		expect(byHook).toEqual(["orders.*: orders.created"]);
		expect(result.testCases[0].failure).toMatchObject({ code: "ERR_WAIT_TIMEOUT", step: 5 });
		expect(error).toContain('waitMessage("orders.*") in step 4 took it');
	});

	it("T-01: a hook for the real topic of a message that came for a pattern", async () => {
		const { byHook, error } = await deliver({
			exchangeType: "topic",
			subscribe: ["orders.*"],
			hooks: ["orders.created"],
			send: ["orders.created", "orders.shipped", "orders.created"],
		});
		expect(error).toBe("");
		expect(byHook).toEqual(["orders.created: orders.created", "orders.created: orders.created"]);
	});

	it.each([
		["orders.#", ["orders", "orders.a", "orders.a.b", "orders.created"]],
		["*.created", ["orders.created"]],
		["#.created", ["created", "orders.created", "shop.orders.created"]],
		["*", ["created", "orders"]],
	])("T-01: the pattern %s gets %j, as the broker sends them", async (hook, topics) => {
		const send = ["created", "orders", "orders.a", "orders.a.b", "orders.created", "shop.orders.created"];
		const { got, error } = await deliver({ exchangeType: "topic", hooks: [hook], subscribe: [hook], send });
		expect(error).toBe("");
		expect(got.map(({ topic }) => topic).toSorted()).toEqual(topics);
	});

	it("L1: an empty routing key has no words, so * does not cover it", async () => {
		const hooks = ["*", "#", "*.#", "#.*"];
		const { byHook, error } = await deliver({ exchangeType: "topic", hooks, subscribe: hooks, send: ["", "a"] });
		expect(error).toBe("");
		expect(byHook).toEqual(["#.*: a", "#: ", "#: a", "*.#: a", "*: a"]);
	});

	it("T-20: the topics of a pattern are those that its type says", async () => {
		interface Shop {
			"shop.eu.orders.created": 1;
			"shop.us.orders.created": 2;
			"shop.us.orders": 3;
			orders: 4;
		}
		const created = ["shop.eu.orders.created", "shop.us.orders.created"] as const;
		const expected = {
			"shop.*.orders.created": created,
			"shop.#": ["shop.eu.orders.created", "shop.us.orders", "shop.us.orders.created"],
			"#.created": created,
			"shop.#.orders": ["shop.us.orders"],
			"shop.us.orders.#": ["shop.us.orders", "shop.us.orders.created"],
			"orders.#": ["orders"],
			"#.orders.#": ["orders", "shop.eu.orders.created", "shop.us.orders", "shop.us.orders.created"],
			"*.*.orders": ["shop.us.orders"],
			"*": ["orders"],
			"#": ["orders", "shop.eu.orders.created", "shop.us.orders", "shop.us.orders.created"],
		} as const;
		type Expected = { [P in keyof typeof expected]: (typeof expected)[P][number] };
		type Types = { [P in keyof typeof expected]: HookMessage<Shop, RabbitMQAdapter<"topic">, P>["topic"] };
		expectTypeOf<Types>().toEqualTypeOf<Expected>();

		const send = [...expected["#"]];
		for (const [pattern, topics] of Object.entries(expected)) {
			const { got, error } = await deliver({ exchangeType: "topic", hooks: [pattern], subscribe: [pattern], send });
			expect([pattern, got.map(({ topic }) => topic).toSorted(), error]).toEqual([pattern, topics, ""]);
		}
	});

	it.each(["fanout", "headers"] as const)("T-03: every hook gets every message of a %s exchange", async (type) => {
		const { got, byHook, error } = await deliver({
			exchangeType: type,
			hooks: ["created", "orders.*"],
			send: ["", "shipped"],
		});
		expect(error).toBe("");
		expect(byHook).toEqual(["created: ", "created: shipped", "orders.*: ", "orders.*: shipped"]);
		expect(got.map((message) => message.metadata.subscriptionPattern).toSorted()).toEqual([
			"",
			"",
			"shipped",
			"shipped",
		]);
	});

	it("T-03: on a direct exchange a name is no pattern", async () => {
		const { byHook, error } = await deliver({
			exchangeType: "direct",
			hooks: ["orders.*", "orders.created", "#"],
			send: ["orders.created", "orders.*", "orders.shipped", ""],
		});
		expect(error).toBe("");
		expect(byHook).toEqual(["orders.*: orders.*", "orders.created: orders.created"]);
	});

	const order = z.object({ orderId: z.string() });
	it("T-04: a schema of a pattern checks its messages", async () => {
		const { result, error } = await deliver({
			exchangeType: "topic",
			hooks: ["#"],
			schema: { "orders.*": z.object({ user: z.string() }), "#": order },
			subscribe: ["orders.*", "#"],
			send: ["orders.created"],
			steps: (sub) => sub.waitMessage("orders.*").timeout(5000),
		});
		expect(result.testCases[0].failure).toMatchObject({ code: "ERR_VALIDATION" });
		expect(error).toMatch(/schema of "orders\.\*": user: .+, schema of "#": orderId: /);
	});

	it("T-04: on a fanout exchange validate() takes the schema of its hook", async () => {
		const { error } = await deliver({
			exchangeType: "fanout",
			hooks: ["created"],
			schema: { created: order, users: z.object({ name: z.string() }) },
			payload: { orderId: "1" },
			subscribe: ["created", "users"],
			send: [""],
			steps: (sub) => {
				sub
					.waitMessage("created")
					.validate()
					.assert(({ payload }) => payload);
			},
		});
		expect(error).toBe("");
	});

	it("several subscribers with overlapping patterns each get a whole batch, one message for each hook", async () => {
		const exchange = uniq("topic");
		const adapter = new RabbitMQAdapter({ url: getRabbitMQConfig().amqpUrl, exchange, exchangeType: "topic" });
		const publisher = new Publisher("pub", { adapter });
		const subscribers = [["orders.*"], ["#"], ["orders.*", "orders.created"]].map((topics, index) => ({
			topics,
			subscriber: new Subscriber(`sub-${index}`, { adapter }),
			got: [] as unknown[],
		}));
		const probe = new Probe("p");
		const result = await scenario({
			name: "s",
			components: [publisher, probe, ...subscribers.map(({ subscriber }) => subscriber)],
		}).run(
			testCase("t", (test) => {
				for (const { subscriber, topics, got } of subscribers) {
					// One hook for each name: a message for two of them comes twice, but the queue has it once
					const sub = test.use(subscriber);
					for (const topic of topics) sub.onMessage(topic).assert(({ payload }) => got.push(payload));
				}
				test.use(publisher).publishBatch("orders.created", [{ payload: 1 }, { payload: 2 }, { payload: 3 }]);
				test.use(probe).run("wait for all", async () => {
					for (const { got, topics } of subscribers) {
						await expect.poll(() => got).toHaveLength(3 * topics.length);
					}
				});
			})
		);
		await system.channel.deleteExchange(exchange);
		expect(errorOf(result)).toBe("");
		expect(subscribers.map(({ got }) => got.toSorted())).toEqual([
			[1, 2, 3],
			[1, 2, 3],
			[1, 1, 2, 2, 3, 3],
		]);
	});

	it("without an exchange a hook for the queue gets a dead letter, which still has its first routing key", async () => {
		const exchange = uniq("dead");
		const dead = await system.bind(exchange, "fanout");
		const queue = await system.queue({ deadLetterExchange: exchange, messageTtl: 1 });
		const subscriber = new Subscriber("sub", { adapter: new RabbitMQAdapter({ url: getRabbitMQConfig().amqpUrl }) });
		system.channel.sendToQueue(queue, Buffer.from("1"));
		const seen: RabbitMQMessage[] = [];
		const result = await scenario({ name: "s", components: [subscriber] }).run(
			testCase("t", (test) => {
				const wait = test.use(subscriber).waitMessage(dead);
				wait.assert((message) => seen.push(message));
			})
		);
		await system.channel.deleteExchange(exchange);
		expect(errorOf(result)).toBe("");
		expect(seen[0].topic).toBe(dead);
		expect(seen[0].metadata.routingKey).toBe(queue);
	});
});
