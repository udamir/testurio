/**
 * RabbitMQ: topics without and with an exchange, acknowledgement, routing, and the end of the process.
 */

import { RabbitMQAdapter, type RabbitMQConnectionConfig } from "@testurio/adapter-rabbitmq";
import amqplib, { type ChannelModel } from "amqplib";
import { JsonCodec, Publisher, type QueueMessage, Subscriber, scenario, testCase } from "testurio";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { RabbitMQConnection } from "../../packages/adapter-rabbitmq/src/rabbitmq.connection";
import { getRabbitMQConfig, isRabbitMQAvailable } from "../containers";
import { type BrokerProxy, startBrokerProxy, type Trouble } from "../helpers/broker-proxy";
import { errorOf, expectCleanEnd } from "../helpers/clean-end";
import { Probe } from "../helpers/probe-component";
import { buildQueueScript, type QueueScript } from "../helpers/queue-script";

const uniq = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

describe.skipIf(!isRabbitMQAvailable())("RabbitMQ", () => {
	/** To look at the broker from outside */
	let broker: ChannelModel;

	beforeAll(async () => {
		broker = await amqplib.connect(getRabbitMQConfig().amqpUrl);
	});
	afterAll(() => broker.close());

	function createPair(
		{ exchange, ...config }: Partial<RabbitMQConnectionConfig> & { exchange?: string } = {},
		options: { schema?: Record<string, z.ZodType> } = {}
	) {
		const url = getRabbitMQConfig().amqpUrl;
		const adapter: RabbitMQAdapter = exchange
			? new RabbitMQAdapter({ url, exchange, ...config })
			: new RabbitMQAdapter({ url, ...config });
		return [new Publisher("pub", { adapter, ...options }), new Subscriber("sub", { adapter, ...options })] as const;
	}

	/** undefined when there is no such queue */
	async function messagesIn(queue: string): Promise<number | undefined> {
		const channel = await broker.createChannel();
		channel.on("error", () => {});
		try {
			const { messageCount } = await channel.checkQueue(queue);
			await channel.close();
			return messageCount;
		} catch {
			return undefined;
		}
	}

	describe("schema of a topic", () => {
		it("T-MQ-03: describes the payload, also with key and headers", async () => {
			const topic = uniq("orders");
			const [publisher, subscriber] = createPair({}, { schema: { [topic]: z.object({ id: z.number() }) } });
			const seen: unknown[] = [];
			const result = await scenario({ name: "s", components: [publisher, subscriber] }).run(
				testCase("t", (test) => {
					const extra = { key: "k", headers: { source: "test" } };
					test.use(publisher).publish(topic, { id: 1 }, extra);
					test.use(publisher).publishBatch(topic, [{ payload: { id: 2 }, ...extra }]);
					for (let i = 0; i < 2; i++) {
						test
							.use(subscriber)
							.waitMessage(topic)
							.validate()
							.assert(({ payload, key, headers }) => seen.push([payload, key, headers]));
					}
				})
			);
			expect(result.passed, errorOf(result)).toBe(true);
			expect(seen).toEqual([
				[{ id: 1 }, "k", { source: "test" }],
				[{ id: 2 }, "k", { source: "test" }],
			]);
			expectCleanEnd(publisher, subscriber);
		});

		it("T-MQ-03: an invalid message fails the wait at once", async () => {
			const topic = uniq("orders");
			const [publisher] = createPair();
			const [, subscriber] = createPair({}, { schema: { [topic]: z.object({ id: z.number() }) } });
			const result = await scenario({ name: "s", components: [publisher, subscriber] }).run(
				testCase("t", (test) => {
					test.use(publisher).publish(topic, { id: "text" });
					test.use(subscriber).waitMessage(topic).timeout(20_000);
				})
			);
			expect(result.testCases[0].failure).toMatchObject({ code: "ERR_VALIDATION", component: "sub" });
			expect(result.testCases[0].duration).toBeLessThan(5000);
		});
	});

	describe("without an exchange", () => {
		it("T-MQ-20: a topic is the name of a queue, which is gone afterwards", async () => {
			const topic = uniq("orders");
			const [publisher, subscriber] = createPair();
			const seen: QueueMessage[] = [];
			const result = await scenario({ name: "s", components: [publisher, subscriber] }).run(
				testCase("t", (test) => {
					test.use(publisher).publish(topic, { id: 1 });
					test
						.use(subscriber)
						.waitMessage(topic)
						.assert((message) => seen.push(message));
				})
			);
			expect(result.passed, errorOf(result)).toBe(true);
			expect(result.warnings).toEqual([]);
			expect(seen).toMatchObject([{ topic, payload: { id: 1 }, metadata: { exchange: "", routingKey: topic } }]);
			expect(await messagesIn(topic)).toBeUndefined();
		});

		it("the queue is durable, because RabbitMQ 4.4 refuses one that is neither durable nor exclusive", async () => {
			const topic = uniq("orders");
			const adapter = new RabbitMQAdapter({ url: getRabbitMQConfig().amqpUrl });
			const subscriber = await adapter.createSubscriber(new JsonCodec());
			await subscriber.subscribe(topic);
			const channel = await broker.createChannel();
			// The broker refuses other options than those of the queue
			await channel.assertQueue(topic, { durable: true, autoDelete: true });
			await channel.close();
			await adapter.dispose();
		});

		it("T-MQ-20: an existing queue is used and stays", async () => {
			const queue = uniq("existing");
			const channel = await broker.createChannel();
			await channel.assertQueue(queue, { durable: true });
			channel.sendToQueue(queue, Buffer.from('{"id":0}'));
			const [, subscriber] = createPair();
			const result = await scenario({ name: "s", components: [subscriber] }).run(
				testCase("t", (test) => {
					test
						.use(subscriber)
						.waitMessage(queue)
						.assert(({ payload }) => expect(payload).toEqual({ id: 0 }));
				})
			);
			expect(result.passed, errorOf(result)).toBe(true);
			expect(await messagesIn(queue)).toBe(0);
			await channel.deleteQueue(queue);
			await channel.close();
		});

		it("T-MQ-20: test cases one after another can use the same topic", async () => {
			const topic = uniq("orders");
			const [publisher, subscriber] = createPair();
			const cases = Array.from({ length: 20 }, (_, id) =>
				testCase(`t${id}`, (test) => {
					test.use(publisher).publish(topic, { id });
					test
						.use(subscriber)
						.waitMessage(topic)
						.assert(({ payload }) => expect(payload).toEqual({ id }));
				})
			);
			const result = await scenario({ name: "s", components: [publisher, subscriber] }).run(cases);
			expect(result.passed, result.error).toBe(true);
		});

		it.each([
			["the same adapter", true],
			["another adapter", false],
		])("T-MQ-20: a second Subscriber of %s cannot use the topic at the same time", async (_, isShared) => {
			const topic = uniq("orders");
			const url = getRabbitMQConfig().amqpUrl;
			const adapter = new RabbitMQAdapter({ url });
			const first = new Subscriber("first", { adapter });
			const second = new Subscriber("second", { adapter: isShared ? adapter : new RabbitMQAdapter({ url }) });
			const publisher = new Publisher("pub", { adapter });
			const result = await scenario({ name: "s", components: [first, second, publisher] }).run(
				testCase("t", (test) => {
					test.use(first).subscribe(topic);
					test.use(second).subscribe(topic);
				})
			);
			expect(result.testCases[0].failure).toMatchObject({ code: "ERR_SUBSCRIBE", component: "second", step: 2 });
			expect(errorOf(result)).toContain(`"second" could not subscribe to ${topic}`);
			expect(errorOf(result)).toContain("set exchange");
		});

		it("T-MQ-20: a pattern is refused", async () => {
			const [, subscriber] = createPair();
			const result = await scenario({ name: "s", components: [subscriber] }).run(
				testCase("t", (test) => test.use(subscriber).waitMessage("orders.*"))
			);
			expect(result.testCases[0].failure?.code).toBe("ERR_SUBSCRIBE");
			expect(errorOf(result)).toContain('Subscriber "sub" could not subscribe to orders.*');
			expect(errorOf(result)).toContain("set exchange");
		});
	});

	it("T-MQ-21: the topic is the routing key, unless routingKey is given; the key is part of the message", async () => {
		const [publisher, subscriber] = createPair({ exchange: uniq("events") });
		const seen: unknown[] = [];
		const result = await scenario({ name: "s", components: [publisher, subscriber] }).run(
			testCase("t", (test) => {
				test.use(publisher).publish("orders", { n: 1 }, { key: "k1" });
				test.use(publisher).publish("orders", { n: 2 }, { key: "k2", routingKey: "other" });
				for (const topic of ["orders", "other"]) {
					test
						.use(subscriber)
						.waitMessage(topic)
						.assert(({ key, headers, payload }) => seen.push([topic, key, headers, payload]));
				}
			})
		);
		expect(result.passed, errorOf(result)).toBe(true);
		expect(seen).toEqual([
			["orders", "k1", undefined, { n: 1 }],
			["other", "k2", undefined, { n: 2 }],
		]);
	});

	describe("a message that cannot be delivered", () => {
		it.each([
			["the default exchange", {}],
			["an exchange", { exchange: uniq("events") }],
		])("T-MQ-22: gives a warning when no queue gets it from %s", async (_, config) => {
			const [publisher] = createPair(config);
			const topic = uniq("nobody");
			const result = await scenario({ name: "s", components: [publisher] }).run(
				testCase("t", (test) => {
					test.use(publisher).publish(topic, { id: 1 });
					test.use(publisher).publishBatch(topic, [{ payload: 1 }, { payload: 2 }]);
				})
			);
			expect(result.passed, errorOf(result)).toBe(true);
			expect(result.testCases[0].warnings).toMatchObject([
				{ code: "WARN_NO_RECEIVER", details: { component: "pub", method: "publish", operation: topic } },
				{ code: "WARN_NO_RECEIVER", details: { component: "pub", method: "publishBatch", operation: topic } },
			]);
		});

		it("T-MQ-22: fails when the exchange does not exist, and the publisher works again afterwards", async () => {
			const exchange = uniq("events");
			const adapter = new RabbitMQAdapter({ url: getRabbitMQConfig().amqpUrl, exchange });
			const publisher = new Publisher("pub", { adapter });
			const probe = new Probe("broker");
			const run = scenario({ name: "s", components: [publisher, probe] });
			const result = await run.run([
				testCase("without", (test) => {
					test.use(probe).run("delete the exchange", async () => {
						const channel = await broker.createChannel();
						await channel.deleteExchange(exchange);
						await channel.close();
					});
					test.use(publisher).publishBatch("orders", [{ payload: 1 }, { payload: 2 }]);
				}),
				testCase("again", (test) => {
					test.use(publisher).publish("orders", { id: 2 });
				}),
			]);
			const [failed, passed] = result.testCases;
			expect(failed.failure).toMatchObject({ code: "ERR_PUBLISH", component: "pub", step: 2 });
			expect(failed.error).toContain('"orders" failed:');
			expect(failed.error).toContain(exchange);
			expect(failed.error).toContain("(entries 1 and 2 of 2)");
			expect(passed.error).toBeUndefined();
		});
	});

	it("T-MQ-12: with autoAck: false each message is settled after its handler", async () => {
		const queue = uniq("ack");
		const channel = await broker.createChannel();
		const dead = uniq("dead");
		await channel.assertQueue(dead, { durable: true });
		await channel.assertQueue(queue, { durable: true, deadLetterExchange: "", deadLetterRoutingKey: dead });
		const [publisher, subscriber] = createPair({ autoAck: false, prefetch: 1 });
		const seen: unknown[] = [];
		const result = await scenario({ name: "s", components: [publisher, subscriber] }).run(
			testCase("t", (test) => {
				for (const n of [1, 2, 3]) test.use(publisher).publish(queue, { n });
				test
					.use(subscriber)
					.onMessage(queue)
					.assert(async ({ payload }) => {
						const { n } = payload as { n: number };
						// With prefetch 1 nothing else is on its way until this one is settled
						await new Promise((resolve) => setTimeout(resolve, 20));
						seen.push(n);
						if (n === 2) throw new Error("handler failed");
						return true;
					});
				test.use(new Probe("p")).run("wait for all", async () => {
					await expect.poll(() => seen, { timeout: 5000 }).toEqual([1, 2, 3]);
				});
			})
		);
		expect(errorOf(result)).toContain("handler failed");
		expect(seen).toEqual([1, 2, 3]);
		expect(await messagesIn(queue)).toBe(0);
		const refused = await channel.get(dead, { noAck: true });
		expect(Object(refused).content?.toString()).toBe('{"n":2}');
		expect(await messagesIn(dead)).toBe(0);
		await channel.deleteQueue(queue);
		await channel.deleteQueue(dead);
		await channel.close();
	});

	it("T-MQ-12: a wait gets a later message although the step of an earlier one has not run", async () => {
		const [publisher, subscriber] = createPair({ exchange: uniq("events"), autoAck: false, prefetch: 1 });
		const result = await scenario({ name: "s", components: [publisher, subscriber] }).run(
			testCase("t", (test) => {
				for (const topic of ["a", "b"]) test.use(publisher).publish(topic, {});
				for (const topic of ["b", "a"]) test.use(subscriber).waitMessage(topic).timeout(3000);
			})
		);
		expect(result.passed, errorOf(result)).toBe(true);
	});

	describe("the process", () => {
		let script: QueueScript;
		let proxy: BrokerProxy | undefined;

		beforeAll(async () => {
			script = await buildQueueScript();
		});
		afterAll(async () => {
			await script.remove();
			await proxy?.close();
		});

		it("T-MQ-08: ends by itself after two runs", async () => {
			const url = getRabbitMQConfig().amqpUrl;
			const { passed, error, lag, stderr } = await script.run({ type: "rabbitmq", config: { url }, runs: 2 });
			expect(passed, error).toEqual([true, true]);
			expect(lag).toBeLessThan(500);
			expect(stderr).toBe("");
		});

		it.each<[Trouble, string]>([
			["cut", "the connection was lost"],
			["freeze", ""],
		])("T-MQ-08: ends by itself when the broker goes away (%s)", async (trouble, reason) => {
			const { host, port, username, password } = getRabbitMQConfig();
			proxy = await startBrokerProxy({ host, port }, trouble);
			const url = `amqp://${username}:${password}@127.0.0.1:${proxy.port}`;
			const output = await script.run({ type: "rabbitmq", config: { url }, troublePort: proxy.troublePort });
			await proxy.close();
			expect(output.passed).toEqual([false]);
			expect(output.error).toContain(reason);
			expect(output.lag).toBeLessThan(500);
			expect(output.stderr).toBe("");
		});
	});

	it("uses the heartbeat of the options, which wins over the URL", async () => {
		for (const [query, heartbeat, expected] of [
			["", 7, 7],
			["?heartbeat=9", undefined, 9],
			["?heartbeat=9", 7, 7],
		] as const) {
			const connection = new RabbitMQConnection({ url: `${getRabbitMQConfig().amqpUrl}${query}`, heartbeat });
			try {
				expect((await connection.model).connection).toMatchObject({ heartbeat: expected });
			} finally {
				await connection.close();
			}
		}
	});

	it("T-MQ-08: dispose() twice, at once and later, and during a start", async () => {
		const adapter = new RabbitMQAdapter({ url: getRabbitMQConfig().amqpUrl });
		await adapter.dispose();
		const codec = { name: "json", wireFormat: "text", encode: JSON.stringify, decode: JSON.parse } as const;
		for (let i = 0; i < 2; i++) {
			await Promise.all([adapter.createPublisher(codec as never), adapter.createSubscriber(codec as never)]);
			await Promise.all([adapter.dispose(), adapter.dispose()]);
			await adapter.dispose();
		}
		const start = adapter.createPublisher(codec as never);
		const refused = expect(start).rejects.toThrow("the adapter was disposed during its start");
		await adapter.dispose();
		await refused;
	});
});
