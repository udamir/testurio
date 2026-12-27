/**
 * Adapters for Redis with a client that is not connected to anything.
 */

import { setTimeout as sleep } from "node:timers/promises";
import { RedisAdapter, RedisPubSubAdapter, RedisPubSubPublisherAdapter } from "@testurio/adapter-redis";
import type { Redis } from "ioredis";
import { defaultJsonCodec, Publisher, scenario, testCase, UsageError } from "testurio";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { errorOf } from "../helpers/clean-end";
import { Probe } from "../helpers/probe-component";
import { FakeRedis, type Outcome } from "../mocks/fakeRedis";

vi.mock("ioredis", async () => {
	const { FakeRedis } = await import("../mocks/fakeRedis");
	return { default: FakeRedis, Redis: FakeRedis };
});

const ADDRESS = { host: "localhost", port: 6379 };

beforeEach(() => {
	FakeRedis.created = [];
	FakeRedis.isSlow = false;
});

describe("Options of the Redis adapters", () => {
	const ADAPTERS: Array<[string, (config: never) => unknown]> = [
		["RedisAdapter", (config) => new RedisAdapter(config)],
		["RedisPubSubAdapter", (config) => new RedisPubSubAdapter(config)],
	];
	const WRONG: Array<[string, unknown, string[]]> = [
		["no options", undefined, ['"host"', "localhost"]],
		["host missing", { port: 6379 }, ['"host"', "localhost"]],
		["host with a protocol", { host: "redis://localhost" }, ['"host"']],
		["port as a text", { host: "localhost", port: "6379" }, ['"port"', '"6379"']],
		["url instead of host", { url: "redis://:s3cret-url@localhost" }, ['"url"', "host", "port"]],
		["an unknown option", { host: "localhost", hots: "x" }, ['"hots"']],
		["a wrong database", { host: "localhost", db: -1 }, ['"db"']],
	];

	it.each(
		ADAPTERS.flatMap(([name, create]) => WRONG.map(([title, ...rest]) => [name, title, create, ...rest] as const))
	)("T-USE-41: %s refuses %s", (name, _, create, config, parts) => {
		const call = () => create(config as never);
		expect(call).toThrow(UsageError);
		expect(call).toThrow(expect.objectContaining({ code: "ERR_INVALID_OPTION" }));
		for (const part of [name, ...parts]) expect(call).toThrow(part);
		expect(call).not.toThrow("s3cret");
	});

	it("T-USE-41: the address may be in the options of ioredis", () => {
		expect(new RedisAdapter({ options: { path: "/run/redis.sock" } }).config).toBeDefined();
		expect(new RedisPubSubAdapter({ redisOptions: { sentinels: [{ host: "a", port: 1 }] } }).type).toBe("redis-pubsub");
	});
});

describe("Errors while publishing to Redis", () => {
	async function createPublisher(results: Outcome[] | null = [], options = {}) {
		const redis = Object.assign(new FakeRedis({ ...ADDRESS, ...options }), { status: "ready", results });
		const publisher = new RedisPubSubPublisherAdapter(redis as unknown as Redis, defaultJsonCodec);
		await publisher.connect();
		return { redis, publisher };
	}
	const messages = [{ payload: 1 }, { payload: 2 }, { payload: 3 }];

	it("T-MQ-24: an entry of publishBatch() that fails is named", async () => {
		const { publisher } = await createPublisher([
			[null, 1],
			[new Error("NOPERM no access"), undefined],
			[null, 1],
		]);
		await expect(publisher.publishBatch("orders", messages)).rejects.toMatchObject({
			code: "ERR_PUBLISH",
			message: expect.stringContaining('"orders" failed: NOPERM no access (entry 2 of 3)'),
		});
	});

	it("T-MQ-24: a batch without a result fails", async () => {
		const { publisher } = await createPublisher(null);
		await expect(publisher.publishBatch("orders", messages)).rejects.toMatchObject({ code: "ERR_PUBLISH" });
	});

	it("T-MQ-24: the receivers of a batch are added up", async () => {
		const { publisher } = await createPublisher([
			[null, 1],
			[null, 0],
			[null, 2],
		]);
		expect(await publisher.publishBatch("orders", messages)).toEqual({ receivers: 3 });
	});

	describe("when the server does not answer", () => {
		beforeEach(() => {
			vi.useFakeTimers();
		});
		afterEach(() => {
			vi.useRealTimers();
		});

		async function publishInSilence(options = {}) {
			const { redis, publisher } = await createPublisher([], options);
			const silence = () => new Promise<never>(() => {});
			redis.publish = silence;
			redis.pipeline = () => ({ publish: () => {}, exec: silence });
			const failures: unknown[] = [];
			publisher.publish("orders", 1).catch((error) => failures.push(error));
			publisher.publishBatch("orders", messages).catch((error) => failures.push(error));
			return failures;
		}

		it("T-MQ-24: publish() and publishBatch() fail after 10 s", async () => {
			const failures = await publishInSilence();
			await vi.advanceTimersByTimeAsync(9_999);
			expect(failures).toEqual([]);
			await vi.advanceTimersByTimeAsync(1);
			const failure = expect.objectContaining({
				code: "ERR_PUBLISH",
				message: expect.stringContaining("the server did not answer within 10000 ms"),
			});
			expect(failures).toEqual([failure, failure]);
		});

		it("T-MQ-24: a longer commandTimeout is not cut to 10 s", async () => {
			const failures = await publishInSilence({ commandTimeout: 30_000 });
			await vi.advanceTimersByTimeAsync(29_000);
			expect(failures).toEqual([]);
		});
	});

	it("T-MQ-24: an error of the connection fails the test case, once for each loss", async () => {
		const publisher = new Publisher("pub", { adapter: new RedisPubSubAdapter(ADDRESS) });
		const result = await scenario({ name: "s", components: [publisher] }).run(
			testCase("t", (test) => {
				test.use(new Probe("network")).run("fail", () => {
					const [client] = FakeRedis.created;
					for (let i = 0; i < 3; i++) client.emit("error", new Error("read ECONNRESET"));
				});
				test.use(publisher).publish("orders", { id: 1 });
			})
		);
		expect(result.passed).toBe(false);
		expect(errorOf(result).match(/read ECONNRESET/g)).toHaveLength(1);
	});
});

describe("dispose() of the Redis adapters", () => {
	it("T-MQ-25: resolves before a connection exists", async () => {
		await new RedisPubSubAdapter(ADDRESS).dispose();
		await new RedisAdapter(ADDRESS).dispose();
		expect(FakeRedis.created).toEqual([]);
	});

	it("T-MQ-25: twice at once sends QUIT once for each client", async () => {
		const adapter = new RedisPubSubAdapter(ADDRESS);
		await adapter.createPublisher();
		await adapter.createPublisher();
		const subscriber = await adapter.createSubscriber();
		await Promise.all([subscriber.close(), adapter.dispose(), adapter.dispose()]);
		await adapter.dispose();
		expect(FakeRedis.created.map(({ quits }) => quits)).toEqual([1, 1]);

		const source = new RedisAdapter(ADDRESS);
		await source.init();
		await Promise.all([source.dispose(), source.dispose()]);
		expect(FakeRedis.created[2]).toMatchObject({ quits: 1, status: "end" });
	});

	it("T-MQ-25: both calls end after the client", async () => {
		const adapter = new RedisPubSubAdapter(ADDRESS);
		await adapter.createPublisher();
		void adapter.dispose();
		await adapter.dispose();
		expect(FakeRedis.created[0].status).toBe("end");
	});

	it("T-MQ-25: does nothing with a client that has quit already", async () => {
		const adapter = new RedisAdapter(ADDRESS);
		await adapter.init();
		await adapter.getClient().quit();
		await adapter.dispose();
		expect(FakeRedis.created[0]).toMatchObject({ quits: 1, disconnects: 0 });
	});

	it("T-MQ-25: ends a connection that is still being made", async () => {
		FakeRedis.isSlow = true;
		const source = new RedisAdapter(ADDRESS);
		const queue = new RedisPubSubAdapter(ADDRESS);
		const starts = [source.init(), queue.createPublisher(), queue.createSubscriber()].map((start) =>
			start.then(
				() => "started",
				({ message }: Error) => message
			)
		);
		await Promise.resolve();
		await Promise.all([source.dispose(), source.dispose(), queue.dispose(), queue.dispose()]);

		for (const message of await Promise.all(starts)) {
			expect(message).toContain("localhost:6379");
			expect(message).toContain("the adapter was disposed during its start");
		}
		expect(FakeRedis.created.map(({ status, disconnects }) => [status, disconnects])).toEqual([
			["end", 1],
			["end", 1],
			["end", 1],
		]);
	});

	it("T-MQ-25: the adapters can be used again afterwards", async () => {
		const adapter = new RedisAdapter(ADDRESS);
		const queue = new RedisPubSubAdapter(ADDRESS);
		for (let i = 0; i < 2; i++) {
			await adapter.init();
			expect(adapter.isConnected()).toBe(true);
			expect((await queue.createPublisher()).isConnected).toBe(true);
			await adapter.dispose();
			await queue.dispose();
			expect(adapter.isConnected()).toBe(false);
			expect(() => adapter.getClient()).toThrow(/not connected/);
		}
	});
});

describe("A Redis subscriber", () => {
	it("reports a lost connection once, and not its own close()", async () => {
		const adapter = new RedisPubSubAdapter(ADDRESS);
		const lost = await adapter.createSubscriber();
		const closed = await adapter.createSubscriber();
		const log: string[] = [];
		lost.onDisconnect(() => log.push("lost"));
		closed.onDisconnect(() => log.push("closed"));

		for (let i = 0; i < 3; i++) FakeRedis.created[0].emit("close");
		await closed.close();

		expect(log).toEqual(["lost"]);
	});

	it.each([
		["that never ends", new Promise(() => {}), ["lost"]],
		["that needs a moment", sleep(5), ["message", "lost"]],
	])("F4: a codec %s does not hold back the report of a lost connection", async (_, decoding, expected) => {
		const adapter = new RedisPubSubAdapter({ ...ADDRESS, usePatterns: true });
		const subscriber = await adapter.createSubscriber({
			name: "slow",
			wireFormat: "text",
			encode: String,
			decode: () => decoding,
		});
		const log: string[] = [];
		subscriber.onMessage(async () => log.push("message") > 0);
		subscriber.onDisconnect(() => log.push("lost"));
		await subscriber.subscribe(["orders.*", "*"]);
		const [redis] = FakeRedis.created;
		redis.emit("pmessageBuffer", Buffer.from("*"), Buffer.from("orders.created"), Buffer.from("1"));
		redis.emit("close");
		await vi.waitFor(() => expect(log).toContain("lost"), 1000);
		expect(log).toEqual(expected);
		await subscriber.close();
	});
});
