/**
 * RabbitMQ: what a message carries, and what becomes of it.
 */

import {
	RabbitMQAdapter,
	type RabbitMQMessage,
	type RabbitMQPublishOptions,
	type RabbitMQQueueConfig,
} from "@testurio/adapter-rabbitmq";
import type { ConsumeMessage } from "amqplib";
import {
	type Codec,
	type DefaultTopics,
	Publisher,
	type PublisherStepBuilder,
	Subscriber,
	type SubscriberStepBuilder,
	scenario,
	testCase,
} from "testurio";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { getRabbitMQConfig, isRabbitMQAvailable } from "../containers";
import { errorOf } from "../helpers/clean-end";
import { Probe } from "../helpers/probe-component";
import { type QueueName, RabbitClient } from "../helpers/rabbit-client";

type QueueAdapter = RabbitMQAdapter<"queue">;

interface Topics {
	[queue: QueueName]: { n: number };
}

describe.skipIf(!isRabbitMQAvailable())("Messages of RabbitMQ", () => {
	/** Another program at the broker */
	let system: RabbitClient;

	beforeAll(async () => {
		system = await RabbitClient.connect();
	});
	afterAll(() => system.close());

	const createAdapter = (config: Partial<RabbitMQQueueConfig> = {}) =>
		new RabbitMQAdapter({ url: getRabbitMQConfig().amqpUrl, ...config });

	describe("with autoAck: false", () => {
		/** The messages 1 to 3 for a Subscriber. Returns what is left in its queue and in the dead letter queue. */
		async function consume(
			declare: (sub: SubscriberStepBuilder<Topics, QueueAdapter>, queue: QueueName, seen: (n: number) => void) => void,
			schema?: z.ZodType<{ n: number }>
		) {
			const { queue, dead } = await system.queueWithDeadLetters();
			const subscriber = new Subscriber<Topics>("sub", {
				adapter: createAdapter({ autoAck: false }),
				schema: schema && { [queue]: schema },
			});
			const publisher = new Publisher("pub", { adapter: createAdapter() });
			const probe = new Probe("p");
			const seen: number[] = [];
			const result = await scenario({ name: "s", components: [publisher, subscriber, probe] }).run(
				testCase("t", (test) => {
					declare(test.use(subscriber), queue, (n) => seen.push(n));
					for (const n of [1, 2, 3]) test.use(publisher).publish(queue, { n });
					test.use(probe).run("wait for the last one", async () => {
						await expect.poll(() => seen).toContain(3);
					});
				})
			);
			return { result, queue: await system.drain(queue), dead: await system.drain(dead) };
		}

		it("T-15: a message whose hook fails is in the dead letter queue, the others are nowhere", async () => {
			const { result, ...left } = await consume((sub, queue, seen) => {
				sub.onMessage(queue).assert("is not 2", ({ payload: { n } }) => {
					seen(n);
					return n !== 2;
				});
			});
			expect(errorOf(result)).toContain("is not 2");
			expect(left).toEqual({ queue: [], dead: [{ n: 2 }] });
		});

		it.each([
			["first", true],
			["second", false],
		])("T-15: of two hooks the %s one fails", async (_, isFirst) => {
			const { result, ...left } = await consume((sub, queue, seen) => {
				const fails = () => sub.onMessage(queue).assert("is not 2", ({ payload: { n } }) => n !== 2);
				if (isFirst) fails();
				sub.onMessage(queue).assert(({ payload: { n } }) => seen(n));
				if (!isFirst) fails();
			});
			expect(errorOf(result)).toContain("is not 2");
			expect(left).toEqual({ queue: [], dead: [{ n: 2 }] });
		});

		it("T-15: every hook passes, also one that drops the message", async () => {
			const { result, ...left } = await consume((sub, queue, seen) => {
				sub.onMessage(queue).assert(({ payload: { n } }) => seen(n));
				sub.onMessage(queue).drop();
			});
			expect(result.passed, errorOf(result)).toBe(true);
			expect(left).toEqual({ queue: [], dead: [] });
		});

		it("T-15: a schema refuses a message", async () => {
			const { result, ...left } = await consume(
				(sub, queue, seen) => sub.onMessage(queue).assert(({ payload: { n } }) => seen(n)),
				z.object({ n: z.number().refine((n) => n !== 2, "is 2") })
			);
			expect(errorOf(result)).toContain("n: is 2");
			expect(left).toEqual({ queue: [], dead: [{ n: 2 }] });
		});

		it("T-15: a message for a wait step is acknowledged, also when its check fails", async () => {
			const { queue, dead } = await system.queueWithDeadLetters();
			const subscriber = new Subscriber<Topics>("sub", { adapter: createAdapter({ autoAck: false }) });
			system.channel.sendToQueue(queue, Buffer.from('{"n":1}'));
			const result = await scenario({ name: "s", components: [subscriber] }).run(
				testCase("t", (test) => {
					const wait = test.use(subscriber).waitMessage(queue);
					wait.assert("is not 1", ({ payload: { n } }) => n !== 1);
				})
			);
			const left = { queue: await system.drain(queue), dead: await system.drain(dead) };
			expect(errorOf(result)).toContain("is not 1");
			expect(left).toEqual({ queue: [], dead: [] });
		});
	});

	describe("F2: a message that is still decoded when the test case ends", () => {
		it.each([
			["reads it", (wire: string) => JSON.parse(wire)],
			[
				"cannot read it",
				() => {
					throw new Error("no such schema");
				},
			],
		])("goes to the next consumer when the codec %s", async (_, read) => {
			const { queue, dead } = await system.queueWithDeadLetters();
			const decoding = Promise.withResolvers<void>();
			const ended = Promise.withResolvers<void>();
			const codec: Codec = {
				name: "registry",
				wireFormat: "text",
				encode: (data) => JSON.stringify(data),
				decode: async (wire) => {
					decoding.resolve();
					await ended.promise;
					return read(String(wire));
				},
			};
			const subscriber = new Subscriber<Topics>("sub", { adapter: createAdapter({ autoAck: false }), codec });
			const probe = new Probe("p");
			const seen: unknown[] = [];
			system.channel.sendToQueue(queue, Buffer.from('{"n":1}'));
			const running = scenario({ name: "s", components: [subscriber, probe] }).run(
				testCase("t", (test) => {
					test
						.use(subscriber)
						.onMessage(queue)
						.assert((message) => seen.push(message));
					test.use(probe).run("wait for the codec", () => decoding.promise);
				})
			);
			await decoding.promise;
			setTimeout(ended.resolve, 200);
			const result = await running;
			expect(errorOf(result)).toBe("");
			expect(seen).toEqual([]);
			await expect.poll(() => system.count(queue)).toBe(1);
			expect((await system.take(queue)).fields.redelivered).toBe(true);
			expect(await system.drain(dead)).toEqual([]);
		});
	});

	it("F1: a wrong option sends nothing, and the next messages arrive", async () => {
		const queue = await system.queue();
		const publisher = new Publisher("pub", { adapter: createAdapter() });
		const long = "x".repeat(300);
		const wrong: [string, RabbitMQPublishOptions][] = [
			["correlationId", { correlationId: long }],
			["headers.n", { headers: { n: Number.POSITIVE_INFINITY } }],
			["headers.n", { headers: { n: -1e300 } }],
			["routingKey", { routingKey: long }],
		];
		const result = await scenario({ name: "s", components: [publisher] }).run(
			...wrong.map(([path, options]) =>
				testCase(path, (test) => {
					test.use(publisher).publishBatch(queue, [{ payload: 1 }, { payload: 2, ...options }, { payload: 3 }]);
				})
			),
			testCase("long queue", (test) => test.use(publisher).publish(long, 1)),
			testCase("right", (test) => {
				test.use(publisher).publish(queue, "right", { correlationId: "x".repeat(255), headers: { n: 1e300 } });
			})
		);
		const errors = result.testCases.map(({ failure }) => failure?.code);
		expect(errors).toEqual([...wrong.map(() => "ERR_INVALID_OPTION"), "ERR_PUBLISH", undefined]);
		expect(await system.drain(queue)).toEqual(["right"]);
	});

	/** Runs the steps of a Publisher and a Subscriber of one adapter */
	async function run(
		declare: (
			pub: PublisherStepBuilder<DefaultTopics, QueueAdapter>,
			sub: SubscriberStepBuilder<DefaultTopics, QueueAdapter>
		) => void
	) {
		const adapter = createAdapter();
		const publisher = new Publisher("pub", { adapter });
		const subscriber = new Subscriber("sub", { adapter });
		const result = await scenario({ name: "s", components: [publisher, subscriber] }).run(
			testCase("t", (test) => declare(test.use(publisher), test.use(subscriber)))
		);
		expect(result.passed, errorOf(result)).toBe(true);
	}

	/** What a Subscriber makes of a message that the system has sent */
	async function receive(queue: string): Promise<RabbitMQMessage> {
		const seen: RabbitMQMessage[] = [];
		await run((_, sub) => {
			sub.waitMessage(queue).assert((message) => seen.push(message) > 0);
		});
		return seen[0];
	}

	/** AMQP cuts a time to its second */
	const isNow = (milliseconds = 0) => Math.abs(Date.now() - milliseconds) < 5000;

	describe("properties", () => {
		const properties = {
			contentType: "application/json",
			contentEncoding: "utf-8",
			correlationId: "c-1",
			replyTo: "answers",
			messageId: "m-1",
			type: "order.created",
			appId: "shop",
			priority: 7,
		};
		const headers = { attempt: 2, ratio: 1.5, isLast: false, source: "test" };
		const options: RabbitMQPublishOptions = { ...properties, expiration: 60_000, key: "k", headers };

		it.each<[string, (pub: PublisherStepBuilder<DefaultTopics, QueueAdapter>, queue: string) => void]>([
			["publish()", (pub, queue) => pub.publish(queue, { n: 1 }, options)],
			["publishBatch()", (pub, queue) => pub.publishBatch(queue, [{ payload: { n: 1 }, ...options }])],
		])("T-10: another program gets all of them from %s", async (_, declare) => {
			const queue = await system.queue();
			await run((pub) => declare(pub, queue));
			const message = await system.take(queue);
			expect(message.content.toString()).toBe('{"n":1}');
			expect(message.properties).toMatchObject({
				...properties,
				expiration: "60000",
				headers: { ...headers, "x-testurio-key": "k" },
			});
		});

		it("T-10: without options a message has only its own id, its time and that it is kept", async () => {
			const queue = await system.queue();
			await run((pub) => pub.publish(queue, 1));
			const { properties: sent } = await system.take(queue);
			const { messageId, timestamp, ...others } = sent;
			expect(messageId).toMatch(/^[\da-f-]{36}$/);
			expect(timestamp).toBeGreaterThan(0);
			const set = Object.entries(others).filter(([, value]) => value !== undefined);
			expect(Object.fromEntries(set)).toEqual({ headers: {}, deliveryMode: 2 });
		});

		it("T-10: a Subscriber sees all of them", async () => {
			const queue = await system.queue();
			system.channel.sendToQueue(queue, Buffer.from("1"), { ...properties, expiration: 60_000, headers });
			const message = await receive(queue);
			expect(message.metadata.properties).toMatchObject({ ...properties, expiration: "60000", headers });
			expect(message.headers).toEqual({ attempt: "2", ratio: "1.5", isLast: "false", source: "test" });
		});

		it("T-10: a message that nobody takes expires into the dead letter queue", async () => {
			const { queue, dead } = await system.queueWithDeadLetters();
			await run((pub) => {
				pub.publish(queue, { n: 1 }, { expiration: 50 });
				pub.publish(queue, { n: 2 });
			});
			const message = await system.take(dead);
			expect(message.content.toString()).toBe('{"n":1}');
			expect(message.properties.headers?.["x-death"]?.[0]).toMatchObject({ reason: "expired", queue });
			expect(await system.drain(queue)).toEqual([{ n: 2 }]);
		});
	});

	describe("request and reply", () => {
		it("T-11: testurio asks, and the system answers", async () => {
			const [requests, replies] = [await system.queue(), await system.queue()];
			const asked: ConsumeMessage[] = [];
			await system.channel.consume(requests, (message) => {
				if (!message || asked.push(message) < 2) return;
				// Both requests are open, and the later one gets its answer first
				for (const { content, properties } of asked.reverse()) {
					const answer = Buffer.from(JSON.stringify({ answerTo: JSON.parse(content.toString()).n }));
					system.channel.sendToQueue(properties.replyTo, answer, { correlationId: properties.correlationId });
				}
			});
			await run((pub, sub) => {
				for (const n of [1, 2]) {
					pub.publish(requests, { n }, { correlationId: `request-${n}`, replyTo: replies });
				}
				for (const n of [1, 2]) {
					sub
						.waitMessage(replies, { matcher: ({ metadata }) => metadata.properties.correlationId === `request-${n}` })
						.assert(({ payload }) => (payload as { answerTo: number }).answerTo === n);
				}
			});
			expect(asked).toHaveLength(2);
		});

		it("T-11: the system asks, and testurio answers with functions", async () => {
			const [requests, replies] = [await system.queue(), await system.queue()];
			for (const n of [1, 2]) {
				const properties = { correlationId: `request-${n}`, replyTo: replies };
				system.channel.sendToQueue(requests, Buffer.from(JSON.stringify({ n })), properties);
			}
			await run((pub, sub) => {
				for (const n of [2, 1]) {
					let request: RabbitMQMessage | undefined;
					sub
						.waitMessage(requests, { matcher: ({ payload }) => (payload as { n: number }).n === n })
						.assert((message) => {
							request = message;
							return true;
						});
					pub.publish(
						"reply",
						() => ({ answerTo: (request?.payload as { n: number }).n }),
						() => {
							const { correlationId, replyTo } = request?.metadata.properties ?? {};
							return { correlationId, routingKey: replyTo };
						}
					);
				}
			});
			const answers = [await system.take(replies), await system.take(replies)];
			expect(answers.map(({ content, properties }) => [properties.correlationId, content.toString()])).toEqual([
				["request-2", '{"answerTo":2}'],
				["request-1", '{"answerTo":1}'],
			]);
		});
	});

	describe("times", () => {
		it("T-14: testurio sends seconds", async () => {
			const queue = await system.queue();
			const start = Date.now();
			await run((pub) => pub.publish(queue, 1));
			const { timestamp } = (await system.take(queue)).properties;
			expect(timestamp).toBeGreaterThanOrEqual(Math.floor(start / 1000));
			expect(timestamp).toBeLessThanOrEqual(Date.now() / 1000);
		});

		it("T-14: testurio reads seconds as milliseconds, and keeps the original", async () => {
			const queue = await system.queue();
			system.channel.sendToQueue(queue, Buffer.from("1"), { timestamp: 1_798_277_297 });
			const message = await receive(queue);
			expect(message.timestamp).toBe(1_798_277_297_000);
			expect(message.metadata.properties.timestamp).toBe(1_798_277_297);
		});

		it("T-14: from testurio to testurio it is now, and without a time there is none", async () => {
			const queue = await system.queue();
			system.channel.sendToQueue(queue, Buffer.from("1"));
			const without = await receive(queue);
			expect(without.timestamp).toBeUndefined();
			expect(without.metadata.properties.timestamp).toBeUndefined();

			await run((pub, sub) => {
				pub.publish(queue, 1);
				sub.waitMessage(queue).assert(({ timestamp }) => isNow(timestamp));
			});
		});
	});

	describe("headers", () => {
		it("T-14: a header of each type is a text, and has its own type in the metadata", async () => {
			const queue = await system.queue();
			const headers = {
				text: "a",
				number: 5,
				isLast: true,
				none: null,
				bytes: Buffer.from("raw"),
				list: ["a", 1],
				table: { inner: { n: 1 } },
			};
			system.channel.sendToQueue(queue, Buffer.from("1"), { headers });
			const message = await receive(queue);
			expect(message.headers).toEqual({
				text: "a",
				number: "5",
				isLast: "true",
				bytes: "raw",
				list: '["a",1]',
				table: '{"inner":{"n":1}}',
			});
			expect(message.metadata.properties.headers).toEqual(headers);
		});

		it("T-14: x-death of a dead letter", async () => {
			const { queue, dead } = await system.queueWithDeadLetters();
			system.channel.sendToQueue(queue, Buffer.from("1"));
			await expect.poll(() => system.count(queue)).toBe(1);
			const delivery = await system.channel.get(queue);
			if (delivery) system.channel.nack(delivery, false, false);

			const message = await receive(dead);
			const [death] = message.metadata.properties.headers["x-death"] ?? [];
			expect(death).toMatchObject({ count: 1, reason: "rejected", queue, exchange: "", "routing-keys": [queue] });
			expect(isNow(death.time.value * 1000)).toBe(true);
			const text = JSON.parse(message.headers?.["x-death"] ?? "");
			expect(text).toMatchObject([{ count: 1, reason: "rejected", queue }]);
		});
	});
});
