/**
 * Options of publish() and publishBatch() for each broker. The clients are not connected to anything.
 */

import { RabbitMQPublisherAdapter } from "@testurio/adapter-rabbitmq";
import { RedisPubSubAdapter, RedisPubSubPublisherAdapter } from "@testurio/adapter-redis";
import type { ChannelModel } from "amqplib";
import type { Redis } from "ioredis";
import type { PartitionerArgs, PartitionMetadata, Producer, ProducerRecord } from "kafkajs";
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
import { checkedPartitioner } from "../../packages/adapter-kafka/src/kafka.partitioner";
import { KafkaPublisherAdapter } from "../../packages/adapter-kafka/src/kafka.publisher.adapter";
import { errorOf } from "../helpers/clean-end";
import { createFakeMQAdapter } from "../mocks/fakeMQAdapter";

/** Takes everything, like the compiler of a project in JavaScript */
type LooseAdapter = IMQAdapter<QueueMessage, Record<string, unknown>, Record<string, unknown>>;
type LoosePublisher = Publisher<DefaultTopics, LooseAdapter>;
type Create = (codec: Codec, sent: unknown[]) => Promise<IMQPublisherAdapter<never, never>>;

/**
 * @param choose - A partitioner of the user
 * @param added - Partitions that the client does not know until it asks again
 */
async function createKafka(
	codec: Codec,
	sent: unknown[],
	choose: (args: PartitionerArgs) => number = () => 0,
	added: number[] = []
) {
	const partitioner = checkedPartitioner(() => choose)();
	const partitionMetadata = [0, 1, 2].map((partitionId) => ({ partitionId }) as PartitionMetadata);
	const send = async ({ topic, messages }: ProducerRecord) => {
		// The client asks for all partitions first, and once more after an answer that its metadata is old
		const askAll = () => messages.map((message) => partitioner({ topic, partitionMetadata, message }));
		try {
			askAll();
		} catch (error) {
			if (!(error instanceof Error && "type" in error)) throw error;
			expect(error.type).toBe("UNKNOWN_TOPIC_OR_PARTITION");
			partitionMetadata.push(...added.splice(0).map((partitionId) => ({ partitionId }) as PartitionMetadata));
			askAll();
		}
		sent.push(...messages);
	};
	const producer = { connect: async () => {}, disconnect: async () => {}, send } as unknown as Producer;
	const adapter = new KafkaPublisherAdapter(producer, codec, () => {});
	await adapter.connect();
	return adapter;
}

/** @param unroutable - Routing keys that no queue is bound to */
async function createRabbit(codec: Codec, sent: unknown[], unroutable: string[] = [], channels: string[][] = []) {
	const createConfirmChannel = async () => createChannel(sent, unroutable, channels);
	const connection = { on: () => {}, createConfirmChannel } as unknown as ChannelModel;
	const adapter = new RabbitMQPublisherAdapter(connection, codec);
	await adapter.connect();
	return adapter;
}

function createChannel(sent: unknown[], unroutable: string[], channels: string[][]) {
	const handlers = new Map<string, (event: unknown) => void>();
	const ids: string[] = [];
	channels.push(ids);
	return {
		on: (event: string, handler: (event: unknown) => void) => handlers.set(event, handler),
		close: async () => handlers.get("close")?.(undefined),
		publish(
			_: string,
			routingKey: string,
			content: Buffer,
			properties: { messageId: string },
			done: (error: null) => void
		) {
			ids.push(properties.messageId);
			if (properties.messageId === "throw") throw new Error("the client failed");
			sent.push({ routingKey, content: content.toString(), properties });
			if (unroutable.includes(routingKey)) handlers.get("return")?.({ properties });
			setImmediate(() => done(null));
		},
	};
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
			["headers.n", Number.NaN, "a text, number, or boolean"],
			["headers.n", Number.POSITIVE_INFINITY, "a text, number, or boolean"],
			["headers.n", -1e300, "a number not below -2^63"]
		);
		// 128 letters of two bytes
		for (const option of [...names, "appId"]) cases.push([option, "é".repeat(128), "a text of at most 255 bytes"]);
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

describe("Limits of AMQP", () => {
	it("F1: the name of a header", async () => {
		const headers = { ["é".repeat(128)]: 1 };
		const { failure, error, sent } = await run(createRabbit, (pub) =>
			pub.publishBatch("orders", [{ payload: 1 }, { payload: 2, headers }])
		);
		expect(failure?.code).toBe("ERR_INVALID_OPTION");
		expect(error).toContain(
			`Invalid option "messages[1].headers.${"é".repeat(20)}..." for publishBatch() of RabbitMQAdapter: expected a name of at most 255 bytes, received "éé`
		);
		expect(sent).toEqual([]);
	});

	it("F1: the topic, unless there is a routing key", async () => {
		const topic = "t".repeat(256);
		const alone = await run(createRabbit, (pub) => pub.publish(topic, 1));
		const batch = await run(createRabbit, (pub) =>
			pub.publishBatch(topic, [{ payload: 1, routingKey: "a" }, { payload: 2 }])
		);
		for (const { failure, error, sent } of [alone, batch]) {
			expect(failure?.code).toBe("ERR_PUBLISH");
			expect(error).toContain("failed: the name has 256 bytes, RabbitMQ allows 255.");
			expect(sent).toEqual([]);
		}
		expect((await run(createRabbit, (pub) => pub.publish(topic, 1, { routingKey: "a" }))).sent).toHaveLength(1);
	});

	it("F1: what fits is sent", async () => {
		const longest = `${"é".repeat(127)}x`;
		const headers = { [longest]: "é".repeat(1000), min: -(2 ** 63), max: 1e300, half: 0.5 };
		const options = { routingKey: longest, correlationId: longest, messageId: longest, headers };
		const { error, sent } = await run(createRabbit, (pub) => pub.publish("orders", 1, options));
		expect(error).toBe("");
		expect(sent).toMatchObject([{ routingKey: longest, properties: { correlationId: longest, headers } }]);
	});

	it("F1: the next messages get a new channel when the client throws", async () => {
		const channels: string[][] = [];
		const create: Create = (codec, sent) => createRabbit(codec, sent, [], channels);
		const { failure, error } = await run(create, (pub) =>
			pub.publishBatch(
				"orders",
				[1, 2, 3].map((payload) => ({ payload, messageId: payload === 2 ? "throw" : `${payload}` }))
			)
		);
		expect(failure?.code).toBe("ERR_PUBLISH");
		expect(error).toContain("the client failed (entry 2 of 3)");
		expect(channels).toEqual([["1", "throw"], ["3"]]);
	});
});

describe("Headers that are not set", () => {
	it.each(ADAPTERS.slice(0, 3))("L4: %s leaves out a header that is undefined", async (_, create) => {
		const headers = { tenant: undefined, trace: "7" };
		const { error, sent } = await run(create, (pub) => {
			pub.publish("orders", 1, { headers });
			pub.publishBatch("orders", [{ payload: 1, headers }]);
		});
		expect(error).toBe("");
		expect(sent).toHaveLength(2);
		for (const message of sent) {
			const wire = typeof message === "string" ? JSON.parse(message) : message;
			expect((wire.properties ?? wire).headers).toStrictEqual({ trace: "7" });
		}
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

	it("a number that AMQP does not have", async () => {
		const { error } = await run(createRabbit, (pub) => pub.publish("orders", 1, { headers: { password: -1e300 } }));
		expect(error).toContain('"headers.password" for publish() of RabbitMQAdapter: expected a number not below -2^63');
		expect(error).toContain('received "***"');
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
		expect(sent).toEqual([]);
	});

	it("F5: Kafka: a partition that does not exist, from an own partitioner", async () => {
		const create: Create = (codec, sent) => createKafka(codec, sent, ({ message }) => (message.key ? 9 : 1));
		const alone = await run(create, (pub) => pub.publish("orders", 1, { key: "a" }));
		expect(alone.error).toContain('publishing to "orders" failed: the topic has no partition 9.');
		const batch = await run(create, (pub) =>
			pub.publishBatch("orders", [{ payload: 1 }, { payload: 2, key: "a" }, { payload: 3, partition: 7 }])
		);
		expect(batch.error).toContain("the topic has no partition 9 or 7 (entries 2 and 3 of 3).");
		expect([alone.sent, batch.sent]).toEqual([[], []]);
		// The option wins, so the partitioner is not asked
		expect((await run(create, (pub) => pub.publish("orders", 1, { key: "a", partition: 2 }))).error).toBe("");
	});

	it("N5: Kafka: a partition that was added during the run", async () => {
		const create = (choose?: () => number) => (codec: Codec, sent: unknown[]) => createKafka(codec, sent, choose, [3]);
		const byOption = await run(create(), (pub) => pub.publishBatch("orders", [{ payload: 1, partition: 3 }]));
		const byPartitioner = await run(
			create(() => 3),
			(pub) => pub.publish("orders", 1)
		);
		expect([byOption.error, byPartitioner.error]).toEqual(["", ""]);
		expect([byOption.sent, byPartitioner.sent]).toMatchObject([[{ value: "1" }], [{ value: "1" }]]);
		const missing = await run(create(), (pub) => pub.publish("orders", 1, { partition: 4 }));
		expect(missing.error).toContain('publishing to "orders" failed: the topic has no partition 4.');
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
		// @ts-expect-error a text
		const create = () => new RedisPubSubAdapter({ host: "localhost", envelope: "yes" });
		expect(create).toThrow('Invalid option "envelope" for RedisPubSubAdapter: expected true or false, received "yes".');
	});
});
