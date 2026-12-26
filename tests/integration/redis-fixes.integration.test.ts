/**
 * Redis: schemas of topics, receivers, and the end of the process.
 */

import { RedisAdapter, RedisPubSubAdapter } from "@testurio/adapter-redis";
import { Publisher, Subscriber, scenario, testCase } from "testurio";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { getRedisConfig, isRedisAvailable } from "../containers";
import { startBrokerProxy, type Trouble } from "../helpers/broker-proxy";
import { errorOf, expectCleanEnd } from "../helpers/clean-end";
import { buildQueueScript, type QueueScript } from "../helpers/queue-script";
import { cutConnections } from "../helpers/redis-client";

const uniq = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

describe.skipIf(!isRedisAvailable())("Redis", () => {
	const address = () => ({ host: getRedisConfig().host, port: getRedisConfig().port });

	it("T-MQ-04: the schema of a topic describes the payload, also with key and headers", async () => {
		const topic = uniq("orders");
		const options = {
			adapter: new RedisPubSubAdapter({ ...address(), envelope: true }),
			schema: { [topic]: z.object({ id: z.number() }) },
		};
		const [publisher, subscriber] = [new Publisher("pub", options), new Subscriber("sub", options)];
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
		expect(result.warnings).toEqual([]);
		expect(seen).toEqual([
			[{ id: 1 }, "k", { source: "test" }],
			[{ id: 2 }, "k", { source: "test" }],
		]);
		expectCleanEnd(publisher, subscriber);
	});

	it("T-MQ-04: an invalid message fails the wait at once", async () => {
		const topic = uniq("orders");
		const adapter = new RedisPubSubAdapter(address());
		const publisher = new Publisher("pub", { adapter });
		const subscriber = new Subscriber("sub", { adapter, schema: { [topic]: z.object({ id: z.number() }) } });
		const result = await scenario({ name: "s", components: [publisher, subscriber] }).run(
			testCase("t", (test) => {
				test.use(publisher).publish(topic, { id: "text" });
				test.use(subscriber).waitMessage(topic).timeout(20_000);
			})
		);
		expect(result.testCases[0].failure).toMatchObject({ code: "ERR_VALIDATION", component: "sub" });
		expect(result.testCases[0].duration).toBeLessThan(5000);
	});

	it("gives its connection the name of the options", async () => {
		const adapter = new RedisAdapter({ ...address(), name: "orders-test" });
		await adapter.init();
		try {
			await expect(adapter.getClient().client("GETNAME")).resolves.toBe("orders-test");
		} finally {
			await adapter.dispose();
		}
	});

	it("a message without a receiver gives a warning", async () => {
		const publisher = new Publisher("pub", { adapter: new RedisPubSubAdapter(address()) });
		const result = await scenario({ name: "s", components: [publisher] }).run(
			testCase("t", (test) => test.use(publisher).publish(uniq("nobody"), {}))
		);
		expect(result.passed, errorOf(result)).toBe(true);
		expect(result.testCases[0].warnings).toMatchObject([{ code: "WARN_NO_RECEIVER" }]);
	});

	it("a database that the server does not have stops the start", async () => {
		const adapter = new RedisAdapter({ ...address(), db: 999 });
		await expect(adapter.init()).rejects.toMatchObject({
			code: "ERR_COMPONENT_START",
			message: expect.stringContaining("DB index is out of range"),
		});
	});

	it("T-MQ-07: a subscriber reports the loss, and gets messages again after its reconnect", async () => {
		const topic = uniq("orders");
		const name = uniq("connection");
		const adapter = new RedisPubSubAdapter({ ...address(), name });
		const admin = new RedisAdapter(address());
		await admin.init();
		const [publisher, subscriber] = [await adapter.createPublisher(), await adapter.createSubscriber()];
		const log: string[] = [];
		subscriber.onDisconnect(() => log.push("lost"));
		subscriber.onMessage(async (_, { payload }) => log.push(String(payload)) > 0);
		await subscriber.subscribe(topic);

		await cutConnections(admin.getClient(), name);
		await expect.poll(() => log).toEqual(["lost"]);
		await expect.poll(() => subscriber.isConnected).toBe(true);
		await expect.poll(async () => Object(await publisher.publish(topic, "again")).receivers).toBe(1);
		await expect.poll(() => log.at(-1)).toBe("again");

		await subscriber.close();
		await Promise.all([adapter.dispose(), adapter.dispose(), admin.dispose()]);
		expect(log.filter((entry) => entry === "lost")).toHaveLength(1);
	});

	describe("the process", () => {
		let script: QueueScript;

		beforeAll(async () => {
			script = await buildQueueScript();
		});
		afterAll(() => script.remove());

		it.each(["redis-pubsub", "redis-data"] as const)("T-MQ-07: ends by itself after two runs (%s)", async (type) => {
			const { passed, error, lag, stderr } = await script.run({ type, config: address(), runs: 2 });
			expect(passed, error).toEqual([true, true]);
			expect(lag).toBeLessThan(500);
			expect(stderr).toBe("");
		});

		it.each<["redis-pubsub" | "redis-data", Trouble, string]>([
			["redis-pubsub", "cut", "ECONNREFUSED"],
			["redis-pubsub", "freeze", ""],
			["redis-data", "cut", ""],
			["redis-data", "freeze", ""],
		])("T-MQ-07: ends by itself when the server goes away (%s, %s)", async (type, trouble, reason) => {
			const proxy = await startBrokerProxy(address(), trouble);
			const config = { host: "127.0.0.1", port: proxy.port };
			const output = await script.run({ type, config, troublePort: proxy.troublePort });
			await proxy.close();
			expect(output.passed).toEqual([false]);
			expect(output.error).toContain(reason);
			expect(output.lag).toBeLessThan(500);
			expect(output.stderr).toBe("");
		});
	});
});
