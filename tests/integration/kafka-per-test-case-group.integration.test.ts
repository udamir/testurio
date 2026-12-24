/**
 * Kafka Per-Test-Case Auto-Generated Consumer Group Integration Tests
 * (task 037 v5.8)
 *
 * Covers the headline default behavior: omit `defaultSubscribeParams.groupId`
 * and every test case gets a unique `testurio-${randomSuffix(8)}` consumer
 * group. The adapter
 * deletes these groups in `dispose()`, not at the end of each test case.
 *
 * Skipped when Docker is unavailable.
 */

import { isDeepStrictEqual } from "node:util";
import { KafkaAdapter } from "@testurio/adapter-kafka";
import { Publisher, Subscriber, TestScenario, testCase } from "testurio";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getKafkaConfig, groupsOfTopic, isKafkaAvailable } from "../containers";
import { createFakeMQAdapter } from "../mocks/fakeMQAdapter";

const uniq = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

describe.skipIf(!isKafkaAvailable())("Kafka Per-TC Auto-Generated Consumer Groups", () => {
	// 5.10 — default behavior: omit groupId; parallel TCs on same topic, both
	//        receive the same publish (unique groupId per TC → independent groups).
	it("5.10 default (no groupId) → parallel TCs on same topic each see all publishes", async () => {
		const kafka = getKafkaConfig();
		const adapter = new KafkaAdapter({
			brokers: kafka.brokers,
			clientId: uniq("5_10"),
			defaultSubscribeParams: { fromBeginning: false }, // groupId omitted → auto-gen
			testMode: true,
		});
		try {
			const publisher = new Publisher("pub", { adapter });
			const subscriber = new Subscriber("sub", { adapter });
			const scenario = new TestScenario({ name: "5.10", components: [subscriber, publisher] });

			const topic = uniq("t-5-10");
			const tcA = testCase("auto-gen A", (test) => {
				const pub = test.use(publisher);
				const sub = test.use(subscriber);
				pub.publish(topic, { which: "A" });
				sub.waitMessage(topic).timeout(10_000);
			});
			const tcB = testCase("auto-gen B", (test) => {
				const pub = test.use(publisher);
				const sub = test.use(subscriber);
				pub.publish(topic, { which: "B" });
				sub.waitMessage(topic).timeout(10_000);
			});

			const result = await scenario.run(tcA, tcB);
			expect(result.passed, result.error).toBe(true);
		} finally {
			await adapter.dispose();
		}
	}, 30_000);

	// 5.11 — per-TC fromBeginning honored with auto-generated groupId.
	it("5.11 per-TC fromBeginning honored under auto-generated groupId", async () => {
		const kafka = getKafkaConfig();
		const adapter = new KafkaAdapter({
			brokers: kafka.brokers,
			clientId: uniq("5_11"),
			defaultSubscribeParams: { fromBeginning: true },
			testMode: true,
		});
		try {
			const publisher = new Publisher("pub", { adapter });
			const subscriber = new Subscriber("sub", { adapter });
			const scenario = new TestScenario({ name: "5.11", components: [subscriber, publisher] });

			const topic = uniq("t-5-11");
			const tc = testCase("auto-gen groupId + fromBeginning:true catches earlier publish", (test) => {
				const pub = test.use(publisher);
				const sub = test.use(subscriber);
				pub.publish(topic, { stamp: "early" });
				sub
					.waitMessage(topic)
					.assert((msg) => isDeepStrictEqual(msg.payload, { stamp: "early" }))
					.timeout(10_000);
			});

			const result = await scenario.run(tc);
			expect(result.passed, result.error).toBe(true);
		} finally {
			await adapter.dispose();
		}
	}, 30_000);

	// 5.12, 5.23 — a generated group outlives its test case, and dispose() deletes it.
	it("5.12, 5.23 generated groups remain after their test case and are deleted by dispose()", async () => {
		const { brokers } = getKafkaConfig();
		const adapter = new KafkaAdapter({ brokers, testMode: true });
		const topic = uniq("t-5-12");
		try {
			for (let testCase = 0; testCase < 2; testCase++) {
				const subscriber = await adapter.createSubscriber();
				await subscriber.subscribe(topic);
				const publisher = await adapter.createPublisher();
				await new Promise<void>((resolve, reject) => {
					subscriber.onMessage(async () => {
						resolve();
						return true;
					});
					publisher.publish(topic, {}).catch(reject);
				});
				await subscriber.close();
			}
			const groups = await groupsOfTopic(brokers, topic);
			expect(groups).toEqual([expect.stringMatching(/^testurio-\w{8}$/), expect.stringMatching(/^testurio-\w{8}$/)]);
		} finally {
			await adapter.dispose();
		}
		expect(await groupsOfTopic(brokers, topic)).toEqual([]);
	});
});

// =============================================================================
// 5.21 b/c — init/stop persistent-hook throws (no Kafka required).
// =============================================================================

describe("Subscriber persistent-hook throw (init / stop handler paths)", () => {
	let consoleErrorSpy: ReturnType<typeof vi.spyOn>;
	beforeEach(() => {
		consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
	});
	afterEach(() => {
		consoleErrorSpy.mockRestore();
	});

	// 5.21b — the call in `init()` throws.
	it("5.21b Subscriber waitMessage registered inside scenario.init throws", () => {
		const subscriber = new Subscriber("sub", { adapter: createFakeMQAdapter() });
		const steps = subscriber.createStepBuilder({ phase: "init", registerStep: () => {} });
		expect(() => steps.waitMessage("init-t")).toThrow(
			expect.objectContaining({ code: "ERR_HOOK_OUTSIDE_TEST_CASE", message: expect.stringContaining("init()") })
		);
	});

	// 5.21c — the call in `stop()` throws.
	it("5.21c Subscriber onMessage registered inside scenario.stop throws", () => {
		const subscriber = new Subscriber("sub", { adapter: createFakeMQAdapter() });
		const steps = subscriber.createStepBuilder({ phase: "stop", registerStep: () => {} });
		expect(() => steps.onMessage("stop-t")).toThrow(/inside testCase\(\) bodies/);
	});
});
