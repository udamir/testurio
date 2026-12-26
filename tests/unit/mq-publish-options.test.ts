/**
 * Options of publish() and publishBatch() for each broker. The clients are not connected to anything.
 */

import { RabbitMQPublisherAdapter } from "@testurio/adapter-rabbitmq";
import { RedisPubSubAdapter, RedisPubSubPublisherAdapter } from "@testurio/adapter-redis";
import type { ChannelModel } from "amqplib";
import type { Redis } from "ioredis";
import type { Message, Producer } from "kafkajs";
import {
	type Codec,
	type DefaultTopics,
	defaultJsonCodec,
	type IMQAdapter,
	type IMQPublisherAdapter,
	Publisher,
	type QueueMessage,
	scenario,
	type TesturioError,
	testCase,
} from "testurio";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { KafkaPublisherAdapter } from "../../packages/adapter-kafka/src/kafka.publisher.adapter";
import { errorOf } from "../helpers/clean-end";
import { createFakeMQAdapter } from "../mocks/fakeMQAdapter";

/** Takes everything, like the compiler of a project in JavaScript */
type LooseAdapter = IMQAdapter<QueueMessage, Record<string, unknown>, Record<string, unknown>>;
type LoosePublisher = Publisher<DefaultTopics, LooseAdapter>;
type Create = (codec: Codec, sent: unknown[]) => Promise<IMQPublisherAdapter<never, never>>;

async function createKafka(codec: Codec, sent: unknown[], partitions = [0, 1, 2]) {
	const send = async ({ messages }: { messages: Message[] }) => {
		const known = messages.filter(({ partition = 0 }) => partitions.includes(partition));
		sent.push(...known);
		return known.map(({ partition = 0 }) => ({ partition }));
	};
	const producer = { connect: async () => {}, disconnect: async () => {}, send } as unknown as Producer;
	const adapter = new KafkaPublisherAdapter(producer, codec, () => {});
	await adapter.connect();
	return adapter;
}

/** @param unroutable - Routing keys that no queue is bound to */
async function createRabbit(codec: Codec, sent: unknown[], unroutable: string[] = []) {
	const handlers = new Map<string, (event: unknown) => void>();
	const channel = {
		on: (event: string, handler: (event: unknown) => void) => handlers.set(event, handler),
		close: async () => handlers.get("close")?.(undefined),
		publish(_: string, routingKey: string, content: Buffer, properties: object, done: (error: null) => void) {
			sent.push({ routingKey, content: content.toString(), properties });
			if (unroutable.includes(routingKey)) handlers.get("return")?.({ properties });
			setImmediate(() => done(null));
		},
	};
	const connection = { on: () => {}, createConfirmChannel: async () => channel } as unknown as ChannelModel;
	const adapter = new RabbitMQPublisherAdapter(connection, codec);
	await adapter.connect();
	return adapter;
}

function createRedis(envelope: boolean): Create {
	return async (codec, sent) => {
		const publish = async (_: string, wire: string) => sent.push(wire);
		const redis = {
			status: "ready",
			options: {},
			on: () => {},
			publish,
			pipeline: () => ({ publish, exec: async () => sent.map(() => [null, 1]) }),
		};
		const adapter = new RedisPubSubPublisherAdapter(redis as unknown as Redis, codec, envelope);
		await adapter.connect();
		return adapter;
	};
}

async function run(create: Create, declare: (pub: ReturnType<LoosePublisher["createStepBuilder"]>) => void) {
	const sent: unknown[] = [];
	const encode = vi.fn((data: unknown, key?: string) => defaultJsonCodec.encode(data, key));
	const codec: Codec = {
		name: "json",
		wireFormat: "text",
		encode,
		decode: (wire, key) => defaultJsonCodec.decode(wire, key),
	};
	const adapter = {
		type: "test",
		createPublisher: (codec: Codec) => create(codec, sent),
		createSubscriber: () => Promise.reject(new Error("not used")),
		dispose: async () => {},
	} as LooseAdapter;
	const publisher: LoosePublisher = new Publisher("pub", { adapter, codec });
	const result = await scenario({ name: "s", components: [publisher] }).run(
		testCase("t", (test) => declare(test.use(publisher)))
	);
	const { failure, warnings } = result.testCases[0];
	return { sent, encode, failure, warnings, error: errorOf(result) };
}

const ADAPTERS: [name: string, create: Create, known: string][] = [
	["KafkaAdapter", createKafka, "key, headers, partition, timestamp"],
	[
		"RabbitMQAdapter",
		createRabbit,
		"key, headers, routingKey, contentType, contentEncoding, correlationId, replyTo, expiration, messageId, type, appId, priority",
	],
	["RedisPubSubAdapter", createRedis(true), "key, headers"],
	["RedisPubSubAdapter", createRedis(false), "key, headers"],
];

describe.each(ADAPTERS)("Options for %s", (name, create, known) => {
	const text = "a text";
	const cases: [option: string, value: unknown, expected: string][] = [["Key", "a", `one of ${known}`]];
	if (create !== ADAPTERS[3][1]) {
		const header = name === "RabbitMQAdapter" ? "a text, number, or boolean" : text;
		cases.push(["key", 7, text], ["headers", ["a"], "an object of headers"], ["headers.a", {}, header]);
	}
	if (name === "KafkaAdapter") {
		cases.push(
			["partition", "1", "a whole number from 0 to 2147483647"],
			["partition", -1, "a whole number from 0 to 2147483647"],
			["timestamp", new Date(0), "a whole number of milliseconds from 0"]
		);
	}
	if (name === "RabbitMQAdapter") {
		const names = ["routingKey", "contentType", "contentEncoding", "correlationId", "replyTo", "messageId", "type"];
		for (const option of [...names, "appId"]) cases.push([option, 5, text]);
		cases.push(
			["expiration", "1000", "a whole number of milliseconds from 0 to 2147483647"],
			["expiration", 1.5, "a whole number of milliseconds from 0 to 2147483647"],
			["priority", 256, "a whole number from 0 to 255"],
			["headers.n", Number.NaN, "a text, number, or boolean"]
		);
	}
	const optionsOf = (path: string, value: unknown) => {
		const [option, header] = path.split(".");
		return { [option]: header ? { b: "1", [header]: value } : value };
	};

	it.each(cases)("T-12: %s: %j is refused, and nothing is sent", async (path, value, expected) => {
		const options = optionsOf(path, value);
		const single = await run(create, (pub) => pub.publish("orders", 1, options));
		expect(single.failure?.code).toBe("ERR_INVALID_OPTION");
		expect(single.error).toContain(`Invalid option "${path}" for publish() of ${name}: expected ${expected}`);
		expect((single.failure?.error as TesturioError).details).toMatchObject({ component: "pub", topic: "orders" });

		const byFunction = await run(create, (pub) => pub.publish("orders", 1, () => options));
		expect(byFunction.error).toContain(`"${path}" for publish()`);

		const batch = await run(create, (pub) =>
			pub.publishBatch("orders", [{ payload: 1 }, { payload: 2, ...options }, { payload: 3 }])
		);
		expect(batch.failure?.code).toBe("ERR_INVALID_OPTION");
		const place = `Invalid option "messages[1].${path}" for publishBatch() of ${name}: expected`;
		expect(batch.error).toContain(place);

		for (const { sent, encode } of [single, byFunction, batch]) {
			expect(sent).toEqual([]);
			expect(encode).not.toHaveBeenCalled();
		}
	});

	it("T-12: an entry of a batch without a payload, and one that is no object", async () => {
		const options = `one of payload, ${known}`;
		const entries: [unknown, string][] = [
			[{ value: 1 }, `"messages[1].value" for publishBatch() of ${name}: expected ${options}`],
			[{}, `"messages[1].payload" for publishBatch() of ${name}: expected the payload of the message`],
			[{ payload: undefined }, `"messages[1].payload"`],
			[5, `"messages[1]" for publishBatch() of ${name}: expected an object, received 5`],
		];
		for (const [entry, message] of entries) {
			const { sent, error } = await run(create, (pub) =>
				pub.publishBatch("orders", () => [{ payload: 1 }, entry as never])
			);
			expect(error).toContain(`Invalid option ${message}`);
			expect(sent).toEqual([]);
		}
	});

	it("T-12: options that are no object", async () => {
		const { error, sent } = await run(create, (pub) => pub.publish("orders", 1, "ORD-1" as never));
		expect(error).toContain(`Invalid option "options" for publish() of ${name}: expected an object, received "ORD-1"`);
		expect(sent).toEqual([]);
	});

	it("T-12: the payload undefined is refused, null is not", async () => {
		for (const payload of [undefined, () => undefined]) {
			const { failure, error, sent } = await run(create, (pub) => pub.publish("orders", payload));
			expect(failure?.code).toBe("ERR_INVALID_ARGUMENT");
			expect(error).toContain(
				'publish() of Publisher "pub": argument "payload" must be a value or a function that returns one, received undefined.'
			);
			expect(sent).toEqual([]);
		}
		expect((await run(create, (pub) => pub.publish("orders", null))).error).toBe("");
	});
});

describe("Options as a function", () => {
	it("T-12: is called when the step runs, after the function of the payload", async () => {
		const log: string[] = [];
		const { sent, error } = await run(createKafka, (pub) => {
			let key = "before";
			pub.publish(
				"orders",
				() => {
					log.push("payload");
					key = "later";
					return 1;
				},
				() => {
					log.push("options");
					return { key };
				}
			);
			log.push("declared");
		});
		expect(error).toBe("");
		expect(log).toEqual(["declared", "payload", "options"]);
		expect(sent).toMatchObject([{ key: "later", value: "1" }]);
	});

	it("T-12: returns no options", async () => {
		const { sent, error } = await run(createKafka, (pub) => pub.publish("orders", 1, () => undefined as never));
		expect(error).toBe("");
		expect(sent).toHaveLength(1);
	});

	it.each(["payload", "options"])("T-12: the one of the %s throws: the step fails, nothing is sent", async (which) => {
		const fail = () => {
			throw new Error("no request yet");
		};
		const { failure, error, sent, encode } = await run(createKafka, (pub) =>
			pub.publish("orders", which === "payload" ? fail : 1, which === "options" ? fail : undefined)
		);
		expect(failure).toMatchObject({ code: "ERR_HANDLER_THREW", step: 1, component: "pub" });
		expect(error).toContain("no request yet");
		expect(error).toContain(`Thrown by: ${which === "payload" ? "factory" : "options"} of publish("orders")`);
		expect(sent).toEqual([]);
		expect(encode).not.toHaveBeenCalled();
	});

	it("T-12: is not called for a payload that the schema refuses", async () => {
		const adapter = createFakeMQAdapter();
		const publisher = new Publisher("pub", { adapter, schema: { orders: z.number() } });
		const options = vi.fn(() => ({ key: "a" }));
		const result = await scenario({ name: "s", components: [publisher] }).run(
			testCase("t", (test) => test.use(publisher).publish("orders", "text" as never, options))
		);
		expect(result.testCases[0].failure?.code).toBe("ERR_VALIDATION");
		expect(options).not.toHaveBeenCalled();
	});
});

describe("Secrets", () => {
	it.each(ADAPTERS.slice(0, 3))("the value of a secret header is not in the error of %s", async (_, create) => {
		const headers = { authorization: { token: "s3cret-token" } };
		const { error } = await run(create, (pub) => pub.publish("orders", 1, { headers }));
		expect(error).toContain('"headers.authorization"');
		expect(error).toContain('received "***"');
		expect(error).not.toContain("s3cret");
	});
});

describe("What the brokers get", () => {
	it("T-16: Kafka: null is a tombstone that no codec writes, with its key and headers", async () => {
		const { sent, encode, error } = await run(createKafka, (pub) => {
			pub.publish("users", null, { key: "7", headers: { a: "1" }, partition: 2, timestamp: 5 });
			pub.publishBatch("users", [{ payload: null, key: "8" }, { payload: 0 }]);
		});
		expect(error).toBe("");
		expect(encode.mock.calls).toEqual([[0, "users"]]);
		expect(sent).toMatchObject([
			{ key: "7", value: null, headers: { a: "1" }, partition: 2, timestamp: "5" },
			{ key: "8", value: null },
			{ key: null, value: "0" },
		]);
	});

	it.each([
		[[{ payload: 1, partition: 7 }], "the topic has no partition 7 (entry 1 of 1)."],
		[
			[{ payload: 1, partition: 0 }, { payload: 2, partition: 7 }, { payload: 3 }, { payload: 4, partition: 7 }],
			"the topic has no partition 7 (entries 2 and 4 of 4).",
		],
		[
			[
				{ payload: 1, partition: 8 },
				{ payload: 2, partition: 7 },
			],
			"the topic has no partition 8 or 7 (entries 1 and 2 of 2).",
		],
	])("T-16: Kafka: partitions that do not exist in %j", async (messages, reason) => {
		const { failure, error, sent } = await run(createKafka, (pub) => pub.publishBatch("orders", messages));
		expect(failure?.code).toBe("ERR_PUBLISH");
		expect(error).toContain(`Publisher "pub": publishing to "orders" failed: ${reason}`);
		// The others are sent, as the client of Kafka does it
		expect(sent).toHaveLength(messages.filter(({ partition = 0 }) => partition < 3).length);
	});

	it("T-10: RabbitMQ: an own messageId finds a message that no queue got", async () => {
		const create: Create = (codec, sent) => createRabbit(codec, sent, ["nobody"]);
		const { warnings, sent } = await run(create, (pub) => {
			pub.publish("nobody", 1, { messageId: "m-1" });
			pub.publish("orders", 1, { messageId: "m-1" });
			pub.publish("orders", 1);
		});
		expect(sent).toMatchObject([
			{ properties: { messageId: "m-1" } },
			{ properties: { messageId: "m-1" } },
			{ properties: { messageId: expect.stringMatching(/^[\da-f-]{36}$/) } },
		]);
		expect(warnings.map(({ message }) => message)).toEqual(['Publisher "pub": publish("nobody") reached nobody.']);
	});

	it("Redis: envelope has to be true or false", () => {
		const create = () => new RedisPubSubAdapter({ host: "localhost", envelope: "yes" as never });
		expect(create).toThrow('Invalid option "envelope" for RedisPubSubAdapter: expected true or false, received "yes".');
	});
});
