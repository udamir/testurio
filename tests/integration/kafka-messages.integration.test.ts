/**
 * Kafka: what a message carries. kafkajs without testurio reads what testurio has sent.
 */

import { KafkaAdapter, type KafkaAdapterConfig } from "@testurio/adapter-kafka";
import { Kafka, type KafkaMessage, logLevel } from "kafkajs";
import {
	type Codec,
	type DefaultTopics,
	defaultJsonCodec,
	Publisher,
	type PublisherStepBuilder,
	Subscriber,
	scenario,
	type TestCaseBuilder,
	testCase,
} from "testurio";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createTopics, getKafkaConfig, isKafkaAvailable } from "../containers";
import { errorOf } from "../helpers/clean-end";
import { Probe } from "../helpers/probe-component";
import { uniq } from "../helpers/rabbit-client";

const user = z.object({ name: z.string() });

describe.skipIf(!isKafkaAvailable())("Messages of Kafka", () => {
	const ends: (() => Promise<void>)[] = [];
	afterEach(async () => {
		for (const end of ends.splice(0)) await end();
	});

	const createAdapter = (config: Partial<KafkaAdapterConfig> = {}) =>
		new KafkaAdapter({ brokers: getKafkaConfig().brokers, testMode: true, ...config });

	/** A topic with the partitions 0, 1 and 2 */
	async function createTopic(): Promise<string> {
		const topic = uniq("messages");
		await createTopics(getKafkaConfig().brokers, [topic], 3);
		return topic;
	}

	/** All messages of a topic, by partition and offset, as another program gets them */
	async function read(topic: string) {
		const messages: (Pick<KafkaMessage, "timestamp"> & {
			partition: number;
			key?: string;
			value: string | null;
			headers: Record<string, string>;
		})[] = [];
		const client = new Kafka({ brokers: getKafkaConfig().brokers, logLevel: logLevel.NOTHING });
		const admin = client.admin();
		await admin.connect();
		const count = (await admin.fetchTopicOffsets(topic)).reduce((sum, { offset }) => sum + Number(offset), 0);
		await admin.disconnect();
		const consumer = client.consumer({ groupId: uniq("other"), maxWaitTimeInMs: 100 });
		ends.push(() => consumer.disconnect());
		await consumer.connect();
		await consumer.subscribe({ topic, fromBeginning: true });
		await consumer.run({
			eachMessage: async ({ partition, message: { key, value, headers = {}, timestamp } }) => {
				const texts = Object.entries(headers).map(([name, header]) => [name, String(header)]);
				messages.push({
					partition,
					key: key?.toString(),
					value: value === null ? null : value.toString(),
					headers: Object.fromEntries(texts),
					timestamp,
				});
			},
		});
		await expect.poll(() => messages.length, { timeout: 20_000 }).toBe(count);
		return messages.sort((a, b) => a.partition - b.partition);
	}

	function publish(
		declare: (pub: PublisherStepBuilder<DefaultTopics, KafkaAdapter>) => void,
		{ codec, ...config }: Partial<KafkaAdapterConfig> & { codec?: Codec } = {}
	) {
		const publisher = new Publisher("pub", { adapter: createAdapter(config), codec });
		return scenario({ name: "s", components: [publisher] }).run(testCase("t", (test) => declare(test.use(publisher))));
	}

	it("T-16: publishes tombstones, and no codec sees them", async () => {
		const topic = await createTopic();
		const encode = vi.fn(async (data: unknown) => `<${data}>`);
		const codec: Codec = { name: "own", wireFormat: "text", encode, decode: defaultJsonCodec.decode };
		const result = await publish(
			(pub) => {
				pub.publish(topic, null, { key: "1", headers: { reason: "gone" }, partition: 0 });
				pub.publishBatch(topic, [
					{ payload: null, key: "2", headers: { reason: "gone too" }, partition: 1 },
					{ payload: "left", key: "3", partition: 2 },
				]);
			},
			{ codec }
		);
		expect(result.passed, errorOf(result)).toBe(true);
		expect(encode).toHaveBeenCalledOnce();
		expect(await read(topic)).toMatchObject([
			{ partition: 0, key: "1", value: null, headers: { reason: "gone" } },
			{ partition: 1, key: "2", value: null, headers: { reason: "gone too" } },
			{ partition: 2, key: "3", value: "<left>", headers: {} },
		]);
	});

	it("T-16: a Subscriber gets a tombstone", async () => {
		const topic = await createTopic();
		const adapter = createAdapter();
		const schema = { [topic]: user.nullable() };
		const publisher = new Publisher("pub", { adapter, schema });
		const subscriber = new Subscriber("sub", { adapter, schema });
		const result = await scenario({ name: "s", components: [publisher, subscriber] }).run(
			testCase("t", (test) => {
				test.use(publisher).publish(topic, { name: "Ann" }, { key: "1" });
				test.use(publisher).publish(topic, null, { key: "1" });
				test
					.use(subscriber)
					.waitMessage(topic, { matcher: ({ payload }) => payload === null })
					.assert(({ key }) => key === "1");
			})
		);
		expect(result.passed, errorOf(result)).toBe(true);
	});

	it("T-16: a schema without nullable() refuses a tombstone", async () => {
		const topic = await createTopic();
		const publisher = new Publisher("pub", { adapter: createAdapter(), schema: { [topic]: user } });
		const steps = [
			(test: TestCaseBuilder) => test.use(publisher).publish(topic, null as never, { key: "1" }),
			(test: TestCaseBuilder) =>
				test.use(publisher).publishBatch(topic, [{ payload: { name: "Ann" } }, { payload: null as never }]),
		];
		const result = await scenario({ name: "s", components: [publisher] }).run(
			steps.map((declare, index) => testCase(`t${index}`, declare))
		);
		expect(result.testCases.map(({ failure }) => failure?.code)).toEqual(["ERR_VALIDATION", "ERR_VALIDATION"]);
		await publish((pub) => pub.publish(topic, "last"));
		// Nothing of the two steps before it is there
		expect(await read(topic)).toMatchObject([{ value: '"last"' }]);
	});

	it("T-16: partition and timestamp", async () => {
		const topic = await createTopic();
		const start = Date.now();
		const result = await publish((pub) => {
			pub.publish(topic, "a", { partition: 2, timestamp: start - 60_000, key: "same" });
			pub.publish(topic, "b", () => ({ partition: 1, key: "same" }));
			pub.publishBatch(topic, [{ payload: "c", partition: 0, timestamp: start - 1, key: "same" }]);
		});
		expect(result.passed, errorOf(result)).toBe(true);
		const [c, b, a] = await read(topic);
		expect(a).toMatchObject({ partition: 2, value: '"a"', timestamp: String(start - 60_000) });
		expect(c).toMatchObject({ partition: 0, value: '"c"', timestamp: String(start - 1) });
		expect(b).toMatchObject({ partition: 1, value: '"b"' });
		// Without the option it is the time of sending
		expect(Number(b.timestamp)).toBeGreaterThanOrEqual(start);
		expect(Number(b.timestamp)).toBeLessThanOrEqual(Date.now());
	});

	it("T-16: a Subscriber sees partition and timestamp", async () => {
		const topic = await createTopic();
		const adapter = createAdapter();
		const publisher = new Publisher("pub", { adapter });
		const subscriber = new Subscriber("sub", { adapter });
		const timestamp = Date.now() - 5000;
		const seen: unknown[] = [];
		const result = await scenario({ name: "s", components: [publisher, subscriber] }).run(
			testCase("t", (test) => {
				test.use(publisher).publish(topic, 1, { partition: 2, timestamp });
				const wait = test.use(subscriber).waitMessage(topic);
				wait.assert(({ timestamp, metadata }) => seen.push(timestamp, metadata.partition) > 0);
			})
		);
		expect(result.passed, errorOf(result)).toBe(true);
		expect(seen).toEqual([timestamp, 2]);
	});

	it("T-16: the option wins over an own partitioner, which chooses for the others", async () => {
		const topic = await createTopic();
		const createPartitioner = () => () => 1;
		const result = await publish(
			(pub) => {
				pub.publishBatch(topic, [{ payload: "own" }, { payload: "option", partition: 0 }]);
			},
			{ producerOptions: { createPartitioner } }
		);
		expect(result.passed, errorOf(result)).toBe(true);
		expect(await read(topic)).toMatchObject([
			{ partition: 0, value: '"option"' },
			{ partition: 1, value: '"own"' },
		]);
	});

	it.each<[string, Partial<KafkaAdapterConfig>]>([
		["the option", {}],
		["the option, without repeated calls of the client", { producerOptions: { retry: { retries: 0 } } }],
		["an own partitioner", { producerOptions: { createPartitioner: () => () => 4 } }],
	])("N5: a partition that is added during the run is used at once, by %s", async (_, config) => {
		const topic = await createTopic();
		const publisher = new Publisher("pub", { adapter: createAdapter(config) });
		const system = new Probe("system");
		const admin = new Kafka({ brokers: getKafkaConfig().brokers, logLevel: logLevel.NOTHING }).admin();
		await admin.connect();
		ends.push(() => admin.disconnect());
		const result = await scenario({ name: "s", components: [publisher, system] }).run(
			testCase("t", (test) => {
				test.use(publisher).publish(topic, "before", { partition: 0 });
				test
					.use(system)
					.run("adds partitions", () => admin.createPartitions({ topicPartitions: [{ topic, count: 5 }] }));
				const options = config.producerOptions?.createPartitioner ? undefined : { partition: 4 };
				test.use(publisher).publish(topic, "after", options);
				test.use(publisher).publishBatch(topic, [
					{ payload: "batch", partition: 3 },
					{ payload: "last", partition: 4 },
				]);
			})
		);
		expect(result.passed, errorOf(result)).toBe(true);
		expect((await read(topic)).map(({ partition, value }) => [partition, value])).toEqual([
			[0, '"before"'],
			[3, '"batch"'],
			[4, '"after"'],
			[4, '"last"'],
		]);
	});

	it.each<[string, Partial<KafkaAdapterConfig>]>([
		["with the defaults", {}],
		["without repeated calls of the client", { producerOptions: { retry: { retries: 0 } } }],
	])("F2: a batch for old and new partitions is written once, %s", async (_, config) => {
		const topic = await createTopic();
		const publisher = new Publisher("pub", { adapter: createAdapter(config) });
		const system = new Probe("system");
		const admin = new Kafka({ brokers: getKafkaConfig().brokers, logLevel: logLevel.NOTHING }).admin();
		await admin.connect();
		ends.push(async () => {
			// The broker of the tests has room for few partitions
			await admin.deleteTopics({ topics: [topic] });
			await admin.disconnect();
		});
		const entries = Array.from({ length: 12 }, (_, i) => ({ payload: i, partition: i % 6 }));
		const result = await scenario({ name: "s", components: [publisher, system] }).run(
			testCase("t", (test) => {
				test.use(publisher).publish(topic, "before", { partition: 0 });
				test
					.use(system)
					.run("adds partitions", () => admin.createPartitions({ topicPartitions: [{ topic, count: 6 }] }));
				test.use(publisher).publishBatch(topic, entries);
			})
		);
		expect(result.passed, errorOf(result)).toBe(true);
		const values = (await read(topic)).map(({ partition, value }) => `${partition} ${value}`);
		expect(values.sort()).toEqual(
			['0 "before"', ...entries.map((entry) => `${entry.partition} ${entry.payload}`)].sort()
		);
	});

	it("T-16: a partition that does not exist fails the step, also in a batch", async () => {
		const topic = await createTopic();
		const alone = await publish((pub) => pub.publish(topic, "a", { partition: 7 }));
		expect(alone.testCases[0].failure?.code).toBe("ERR_PUBLISH");
		expect(errorOf(alone)).toContain(`Publisher "pub": publishing to "${topic}" failed: the topic has no partition 7.`);

		const batch = await publish((pub) => {
			pub.publishBatch(topic, [
				{ payload: "there", partition: 0 },
				{ payload: "lost", partition: 7 },
			]);
		});
		expect(batch.testCases[0].failure?.code).toBe("ERR_PUBLISH");
		expect(errorOf(batch)).toContain("the topic has no partition 7 (entry 2 of 2).");

		// A partitioner for the topic of the system, which has more partitions
		const ofPartitioner = await publish((pub) => pub.publish(topic, "a"), {
			producerOptions: { createPartitioner: () => () => 9 },
		});
		expect(errorOf(ofPartitioner)).toContain("failed: the topic has no partition 9.");
		expect(await read(topic)).toEqual([]);
	});
});
