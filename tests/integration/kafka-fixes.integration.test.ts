/**
 * The Kafka adapter with a broker: no message is lost, groups, and the end of a run.
 */

import { KafkaAdapter, type KafkaAdapterConfig } from "@testurio/adapter-kafka";
import { type IMQSubscriberAdapter, Publisher, type QueueMessage, Subscriber, scenario, testCase } from "testurio";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createTopics, getKafkaConfig, groupsOfTopic, isKafkaAvailable } from "../containers";
import { errorOf, expectCleanEnd } from "../helpers/clean-end";
import { runScript } from "../helpers/run-script";

const uniq = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const adapters: KafkaAdapter[] = [];
function kafkaAdapter(options: Partial<KafkaAdapterConfig> = {}): KafkaAdapter {
	const adapter = new KafkaAdapter({ brokers: getKafkaConfig().brokers, testMode: true, ...options });
	adapters.push(adapter);
	return adapter;
}

/** Payloads by topic */
function collect(subscriber: IMQSubscriberAdapter<QueueMessage, unknown>) {
	const seen: unknown[] = [];
	subscriber.onMessage(async (_, { payload }) => seen.push(payload) > 0);
	return seen;
}

describe.skipIf(!isKafkaAvailable())("Kafka", () => {
	afterEach(async () => {
		await Promise.all(adapters.splice(0).map((adapter) => adapter.dispose()));
	});

	it("T-MQ-02: the schema of a topic checks what is sent and what arrives", async () => {
		const adapter = kafkaAdapter();
		const topic = uniq("schema");
		const schema = { [topic]: z.object({ id: z.number() }) };
		const strict = new Publisher("strict", { adapter, schema });
		const loose = new Publisher("loose", { adapter });
		const subscriber = new Subscriber("sub", { adapter, schema });
		const components = [strict, loose, subscriber];

		const result = await scenario({ name: "s", components }).run([
			testCase("valid", (test) => {
				test.use(strict).publish(topic, { id: 1 }, { key: "k", headers: { source: "test" } });
				test
					.use(subscriber)
					.waitMessage(topic)
					.assert(({ key, headers }) => key === "k" && headers?.source === "test");
			}),
			testCase("sent", (test) => {
				test.use(strict).publishBatch(topic, [{ payload: { id: 1 } }, { payload: { id: "2" } }] as never);
			}),
			testCase("received", (test) => {
				test.use(loose).publish(topic, { id: "3" });
				test.use(subscriber).waitMessage(topic).timeout(20_000);
			}),
		]);

		expect(result.testCases.map(({ failure }) => failure?.code)).toEqual([
			undefined,
			"ERR_VALIDATION",
			"ERR_VALIDATION",
		]);
		expect(errorOf(result, "sent")).toContain("messages[1]");
	});

	it.each([true, false])("T-MQ-15: nothing is lost after subscribe(), testMode %s", async (testMode) => {
		const adapter = kafkaAdapter({ testMode });
		const publisher = await adapter.createPublisher();
		const times: number[] = [];

		const runs = Array.from({ length: 20 }, async (_, run) => {
			const [first, second] = [uniq("first"), uniq("second")];
			// Three partitions, so that a start offset is needed for each of them
			if (run % 2) await createTopics(getKafkaConfig().brokers, [first], 3);
			const subscriber = await adapter.createSubscriber();
			const seen = collect(subscriber);
			const send = (topic: string, value: string) =>
				Promise.all(["a", "b", "c", "d"].map((key) => publisher.publish(topic, value + key, { key })));

			const start = performance.now();
			await subscriber.subscribe(first);
			times.push(performance.now() - start);
			await send(first, "new ");
			// The consumer starts again, and the messages of the first topic may still be on their way
			const adding = subscriber.subscribe(second);
			await send(first, "during ");
			await adding;
			await Promise.all([send(first, "after "), send(second, "added ")]);

			const expected = ["new", "during", "after", "added"].flatMap((name) =>
				["a", "b", "c", "d"].map((key) => `${name} ${key}`)
			);
			await vi.waitFor(() => expect(new Set(seen)).toEqual(new Set(expected)), { timeout: 10_000 });
			await subscriber.close();
		});

		await Promise.all(runs);
		expect(times).toHaveLength(20);
	});

	it("reads from the end of a topic unless it is told otherwise", async () => {
		const adapter = kafkaAdapter();
		const publisher = await adapter.createPublisher();
		const topic = uniq("history");
		await createTopics(getKafkaConfig().brokers, [topic], 2);
		await Promise.all([1, 2, 3].map((n) => publisher.publish(topic, `old ${n}`, { key: String(n) })));
		const [fromEnd, fromBeginning] = [await adapter.createSubscriber(), await adapter.createSubscriber()];
		const [end, all] = [collect(fromEnd), collect(fromBeginning)];
		await Promise.all([fromEnd.subscribe(topic), fromBeginning.subscribe(topic, { fromBeginning: true })]);

		await publisher.publish(topic, "new");

		await vi.waitFor(() => expect([...all].sort()).toEqual(["new", "old 1", "old 2", "old 3"]), { timeout: 10_000 });
		await vi.waitFor(() => expect(end).toEqual(["new"]), { timeout: 10_000 });
	});

	it("T-MQ-18: test cases that share a group need the same topics", async () => {
		const groupId = uniq("shared");
		const adapter = kafkaAdapter({ defaultSubscribeParams: { groupId } });
		const publisher = new Publisher("pub", { adapter });
		const subscriber = new Subscriber("sub", { adapter });
		const target = scenario({ name: "s", components: [publisher, subscriber] });
		/** Holds its subscription until both have tried theirs */
		const both = (names: [string, string]) => {
			let open = 0;
			const isReady = () => {
				open++;
				return vi.waitFor(() => expect(open).toBe(2), { timeout: 10_000 });
			};
			const [first, second] = names.map((topic, index) =>
				testCase(`t${index}`, (test) => {
					test.use(subscriber).onMessage(topic);
					test.use(publisher).publish(topic, async () => {
						await isReady();
						return {};
					});
				})
			);
			return [first, second] as const;
		};

		const same = uniq("same");
		const allowed = await target.run(...both([same, same]));
		expect(allowed.passed, errorOf(allowed)).toBe(true);

		const topics: [string, string] = [uniq("a"), uniq("b")];
		const refused = await target.run(
			...topics.map((topic, index) =>
				testCase(`t${index}`, (test) => {
					test.use(publisher).publish(topic, {});
					test.use(subscriber).waitMessage(topic).timeout(2000);
				})
			)
		);
		const failures = refused.testCases.filter(({ status }) => status !== "passed");
		expect(failures).toHaveLength(1);
		expect(failures[0].failure).toMatchObject({ code: "ERR_SUBSCRIBE" });
		expect(failures[0].error).toContain(`consumer group "${groupId}" is used by another test case for other topics`);
		expect(failures[0].error).toContain("remove defaultSubscribeParams.groupId");
		expectCleanEnd(publisher, subscriber);
	});

	it("T-MQ-09: a process with two runs ends by itself and leaves no groups", async () => {
		const [broker] = getKafkaConfig().brokers;
		const topic = uniq("exit");

		const { stdout, stderr } = await runScript("kafka-exit", [broker, topic, uniq("client")]);

		const { results, lag } = JSON.parse(stdout);
		expect(results).toEqual([{ passed: true }, { passed: true }]);
		expect(lag).toBeLessThan(2000);
		expect(stderr).not.toContain("KafkaJS");
		expect(await groupsOfTopic([broker], topic)).toEqual([]);
	});
});
