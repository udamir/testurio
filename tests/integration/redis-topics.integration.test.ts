/**
 * Redis Pub/Sub with patterns: which hooks get a message, and by which name. Redis sends a message once for each
 * pattern that matches, and a test case gets it once.
 */

import { readFileSync } from "node:fs";
import path from "node:path";

import { RedisAdapter, RedisPubSubAdapter, type RedisPubSubMessage } from "@testurio/adapter-redis";
import type { RedisOptions } from "ioredis";
import { type HookMessage, Publisher, Subscriber, type SubscriberStepBuilder, scenario, testCase } from "testurio";
import { describe, expect, expectTypeOf, it } from "vitest";
import type { z } from "zod";
import { getRedisConfig, isRedisAvailable } from "../containers";
import { startByteProxy } from "../helpers/byte-proxy";
import { errorOf } from "../helpers/clean-end";
import { Probe } from "../helpers/probe-component";
import { cutConnections } from "../helpers/redis-client";
import { inBothOrders, ORDER, schemas, schemaTable } from "../helpers/schema-table";

const TLS_DIR = path.join(import.meta.dirname, "../fixtures/tls");
/** The certificate is for another name */
const checkServerIdentity = () => undefined;

const uniq = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

interface Case {
	/** Names below a prefix of the test */
	hooks: string[];
	subscribe?: string[];
	/** Channels of the messages */
	send?: string[];
	schema?: Record<string, z.ZodType>;
	payload?: unknown;
	/** The hooks call .validate() */
	validates?: boolean;
	steps?: (sub: SubscriberStepBuilder, prefix: string) => void;
}

describe.skipIf(!isRedisAvailable())("Topics of Redis Pub/Sub", () => {
	/** Publishes to a test case with a hook for each name. Returns what the hooks got. */
	async function deliver({
		hooks,
		subscribe,
		send = ["orders.created"],
		schema = {},
		payload = { n: 1 },
		validates,
		steps,
	}: Case) {
		const { host, port } = getRedisConfig();
		const adapter = new RedisPubSubAdapter({ host, port, usePatterns: true });
		const publisher = new Publisher("pub", { adapter });
		const probe = new Probe("p");
		const prefix = uniq("t");
		const subscriber = new Subscriber("sub", {
			adapter,
			autoSubscribe: !subscribe,
			schema: Object.fromEntries(Object.entries(schema).map(([name, value]) => [`${prefix}.${name}`, value])),
		});
		const got: { hook: string; message: RedisPubSubMessage }[] = [];
		let isDone = false;
		const result = await scenario({ name: "s", components: [publisher, subscriber, probe] }).run(
			testCase("t", (test) => {
				const sub = test.use(subscriber);
				for (const hook of hooks) {
					const step = sub.onMessage(`${prefix}.${hook}`);
					(validates ? step.validate() : step).assert((message) => got.push({ hook, message }));
				}
				sub.onMessage(`${prefix}-last`).assert(() => {
					isDone = true;
					return true;
				});
				if (subscribe) sub.subscribe([...subscribe.map((name) => `${prefix}.${name}`), `${prefix}-last`]);
				for (const channel of send) test.use(publisher).publish(`${prefix}.${channel}`, payload);
				steps?.(sub, prefix);
				test.use(publisher).publish(`${prefix}-last`, {});
				test.use(probe).run("wait for the last one", () => expect.poll(() => isDone).toBe(true));
			})
		);
		const topics = new Set(got.map(({ message }) => message.topic.slice(prefix.length + 1)));
		const patterns = got.map(({ message }) => message.metadata.pattern);
		return {
			byHook: got.map(({ hook }) => hook).toSorted(),
			topics: [...topics],
			patterns: patterns.map((pattern) => pattern?.slice(prefix.length + 1)).toSorted(),
			error: errorOf(result).replaceAll(`${prefix}.`, ""),
			failure: result.testCases[0].failure,
		};
	}

	const names = ["*", "orders.*", "orders.created"];
	it.each([
		[names[0], names[1], names[2]],
		[names[2], names[1], names[0]],
		[names[1], names[2], names[0]],
	])("T-02: hooks %s, %s and %s each get one message with its real channel", async (...hooks) => {
		expect(await deliver({ hooks })).toMatchObject({
			byHook: names,
			topics: ["orders.created"],
			// The one that was subscribed first
			patterns: Array(3).fill(hooks[0]),
			error: "",
		});
	});

	it("T-02: a hook for the channel of a message that came for a pattern", async () => {
		expect(await deliver({ subscribe: ["orders.*"], hooks: ["orders.created"] })).toMatchObject({
			byHook: ["orders.created"],
			topics: ["orders.created"],
			patterns: ["orders.*"],
			error: "",
		});
	});

	it.each([
		[["*", "orders.*"]],
		[["orders.*", "*", "orders.created"]],
	])("T-02: subscribed to %j, a hook for the channel gets the message once", async (subscribe) => {
		const { byHook, error } = await deliver({ subscribe, hooks: ["orders.created"] });
		expect({ byHook, error }).toEqual({ byHook: ["orders.created"], error: "" });
	});

	it("T-02: one wait step gets the message, the other one times out", async () => {
		const { byHook, failure, error } = await deliver({
			hooks: ["orders.*"],
			steps: (sub, prefix) => {
				sub.waitMessage(`${prefix}.orders.*`).assert(({ topic }) => topic === `${prefix}.orders.created`);
				sub.waitMessage(`${prefix}.orders.created`).timeout(300);
			},
		});
		expect(byHook).toEqual(["orders.*"]);
		expect(failure).toMatchObject({ code: "ERR_WAIT_TIMEOUT", step: 5 });
		expect(error).toContain('waitMessage("orders.*") in step 4 took it');
	});

	it("T-02: two waits with overlapping names get two messages", async () => {
		const { error } = await deliver({
			hooks: [],
			send: ["orders.created", "orders.created"],
			steps: (sub, prefix) => {
				sub.waitMessage(`${prefix}.orders.*`).timeout(2000);
				sub.waitMessage(`${prefix}.orders.created`).timeout(2000);
			},
		});
		expect(error).toBe("");
	});

	describe("Schemas of channels and patterns (T-04)", () => {
		const cases = inBothOrders(schemaTable("*").filter(({ delivers }) => delivers === "topic"));
		const run = ({ schema, send, ...row }: (typeof cases)[number], validates: boolean) =>
			deliver({
				payload: ORDER,
				...row,
				send: [send],
				schema: Object.fromEntries(Object.entries(schema).map(([name, kind]) => [name, schemas[kind]])),
				validates,
			});

		it.each(cases)("$id, $order: the automatic check", async (row) => {
			const { byHook, error } = await run(row, false);
			expect(byHook).toEqual(row.passes.toSorted());
			expect(error).toContain(row.error ?? "");
			expect(error === "").toBe(row.error === undefined);
		});

		it.each(cases)("$id, $order: validate() in the hooks", async (row) => {
			const { error: expected = "", validateError = expected } = row;
			const { byHook, error } = await run(row, true);
			expect(byHook).toEqual(row.valid.toSorted());
			expect(error).toContain(validateError);
			expect(error === "").toBe(validateError === "");
		});
	});

	it("T-20: the channels of a pattern are those that its type says", async () => {
		interface Channels {
			"events:user:1": 1;
			"events:order:2": 2;
			other: 3;
		}
		const expected = {
			"events:*": ["events:order:2", "events:user:1"],
			"events:*:2": ["events:order:2"],
			"events:user:?": ["events:user:1"],
			"*": ["events:order:2", "events:user:1", "other"],
		} as const;
		type Expected = { [P in keyof typeof expected]: (typeof expected)[P][number] };
		type Types = { [P in keyof typeof expected]: HookMessage<Channels, RedisPubSubAdapter<false, true>, P>["topic"] };
		expectTypeOf<Types>().toEqualTypeOf<Expected>();

		for (const [pattern, topics] of Object.entries(expected)) {
			const result = await deliver({ hooks: [pattern], send: ["events:user:1", "events:order:2", "other"] });
			expect([pattern, result.topics.toSorted(), result.error]).toEqual([pattern, topics, ""]);
		}
	});

	interface Connection {
		port?: number;
		envelope?: boolean;
		redisOptions?: RedisOptions;
	}

	/** A subscriber without a test case, and two publishers with their own connections */
	async function connect(names: string[], { port, envelope, redisOptions }: Connection = {}) {
		const server = { host: getRedisConfig().host, port: getRedisConfig().port };
		const [prefix, name] = [uniq("t"), uniq("connection")];
		const settings = { envelope, usePatterns: true, name };
		const adapter = new RedisPubSubAdapter({ ...server, ...settings, port: port ?? server.port, redisOptions });
		const senders = [new RedisPubSubAdapter({ ...server, envelope }), new RedisPubSubAdapter({ ...server, envelope })];
		const publishers = await Promise.all(senders.map((sender) => sender.createPublisher()));
		const subscriber = await adapter.createSubscriber();
		/** `channel payload: names` */
		const got: string[] = [];
		const log: string[] = [];
		const short = (text: string) => text.slice(prefix.length + 1);
		subscriber.onMessage(async (topic, { payload }, matching) => {
			const text = `${short(topic)} ${payload}: ${[matching ?? []].flat().map(short).join(" ")}`;
			log.push(text);
			return got.push(text) > 0;
		});
		subscriber.onError(({ message }) => log.push(message));
		subscriber.onDisconnect(() => log.push("lost"));
		await subscriber.subscribe(names.map((entry) => `${prefix}.${entry}`));
		const [first, second] = publishers.map(
			(publisher) => (channel: string, payload: unknown) => publisher.publish(`${prefix}.${channel}`, payload)
		);
		return {
			prefix,
			name,
			subscriber,
			got,
			log,
			first,
			second,
			async [Symbol.asyncDispose]() {
				await subscriber.close();
				await Promise.all([adapter, ...senders].map((entry) => entry.dispose()));
			},
		};
	}

	/** They match `orders.created` in the order of this list, `x*` does not */
	const several = ["orders.*", "*", "orders.created", "x*"];
	const inPieces = (work: (port: number) => Promise<void>) => async () => {
		const proxy = await startByteProxy(getRedisConfig(), { pieceSize: 50 });
		try {
			await work(proxy.port);
		} finally {
			await proxy.close();
		}
	};

	it.each([
		["as Redis sends them", (work: (port?: number) => Promise<void>) => () => work()],
		["in pieces", inPieces],
	] as const)("equal messages of two publishers at the same moment stay as many as they are, %s", async (_, arrive) => {
		await arrive(async (port) => {
			await using connection = await connect(several, { port });
			const { first, second, got } = connection;
			await Promise.all(
				Array.from({ length: 200 }, () => [first, second].map((send) => send("orders.created", 1))).flat()
			);
			await expect.poll(() => got.length).toBeGreaterThanOrEqual(400);
			await first("x", "last");
			await expect.poll(() => got.at(-1)).toBe("x last: * x*");
			expect(got.slice(0, -1)).toEqual(Array(400).fill("orders.created 1: orders.* * orders.created"));
		})();
	});

	it("patterns that match each other's channel", async () => {
		await using connection = await connect(["a*", "?*", "[ab]?"]);
		const { first, got } = connection;
		for (const channel of ["a*", "?*", "[ab]?", "a*", "bc"]) await first(channel, 1);
		await expect.poll(() => got).toHaveLength(5);
		expect(got).toEqual(["a* 1: a* ?* [ab]?", "?* 1: ?*", "[ab]? 1: ?*", "a* 1: a* ?* [ab]?", "bc 1: ?* [ab]?"]);
	});

	it.each([false, true])("messages keep their order and their content, envelope: %s", async (envelope) => {
		await using connection = await connect(several, { envelope });
		const { first, got } = connection;
		const texts = [
			"",
			"\r\n*3\r\n",
			"\u0000é😀",
			"x".repeat(100_000),
			...Array.from({ length: 100 }, (_, i) => `${i}`),
		];
		await Promise.all(texts.map((text) => first("orders.created", text)));
		await expect.poll(() => got).toHaveLength(texts.length);
		expect(got).toEqual(texts.map((text) => `orders.created ${text}: orders.* * orders.created`));
	});

	it("unsubscribe() at the moment of a message: each one comes once, with the names that Redis knew", async () => {
		await using connection = await connect(several);
		const { first, subscriber, prefix, got } = connection;
		await Promise.all([
			first("orders.created", 1),
			subscriber.unsubscribe([`${prefix}.*`, `${prefix}.orders.*`]),
			first("orders.created", 1),
			first("orders.created", 1),
		]);
		await first("orders.created", "last");
		await expect.poll(() => got.at(-1)).toBe("orders.created last: orders.created");
		expect(got).toHaveLength(4);
	});

	it("close() while the copies of a message arrive", async () => {
		const proxy = await startByteProxy(getRedisConfig(), { pieceSize: 20 });
		const connection = await connect(several, { port: proxy.port });
		await Promise.all([connection.first("orders.created", 1), connection.subscriber.close()]);
		const count = connection.log.length;
		await connection[Symbol.asyncDispose]();
		await proxy.close();
		expect(connection.log).toHaveLength(count);
		expect(connection.log).not.toContain("lost");
	});

	it("after a reconnect a message for a pattern comes once, with the same names", async () => {
		await using connection = await connect(several);
		const { first, got, log, name } = connection;
		const admin = new RedisAdapter({ host: getRedisConfig().host, port: getRedisConfig().port });
		await admin.init();
		await first("orders.created", 1);
		await expect.poll(() => got).toHaveLength(1);

		await cutConnections(admin.getClient(), name);
		await expect.poll(() => log).toContain("lost");
		await expect.poll(async () => Object(await first("orders.probe", "")).receivers).toBeGreaterThan(0);
		await first("orders.created", "again");
		await first("orders.created", "again");
		await expect.poll(() => got.filter((text) => text.includes("again"))).toHaveLength(2);
		await admin.dispose();
		expect(got.at(-1)).toBe("orders.created again: orders.* * orders.created");
		expect(got.at(-2)).toBe(got.at(-1));
	});

	it("a connection that is lost between the copies: the message comes once, before the loss", async () => {
		const proxy = await startByteProxy(getRedisConfig());
		await using connection = await connect(several, { port: proxy.port });
		const { first, got, log } = connection;
		proxy.cutBehind("the first copy");
		await first("orders.created", "the first copy");
		await expect.poll(() => log).toContain("lost");
		// JSON has a quote and a line end behind the text, so this copy is not complete
		expect(got).toEqual([]);

		await expect.poll(async () => Object(await first("orders.probe", "")).receivers).toBeGreaterThan(0);
		await expect.poll(() => got.length).toBeGreaterThan(0);
		log.length = 0;
		got.length = 0;
		// The end of the first copy, and the begin of the second one
		proxy.cutBehind('"cut"\r\n*4');
		await first("orders.created", "cut");
		await expect.poll(() => log).toEqual([expect.stringMatching(/^orders\.created cut: \S+$/), "lost"]);
		await expect.poll(async () => Object(await first("orders.probe", "")).receivers).toBeGreaterThan(0);
		await expect.poll(() => got.at(-1)).toContain("orders.probe");
		expect(got.filter((text) => text.includes("cut"))).toHaveLength(1);
		await proxy.close();
	});

	it("a wait gets the message whose other copies were lost with the connection", async () => {
		const proxy = await startByteProxy(getRedisConfig());
		const { host, port } = getRedisConfig();
		const publisher = new Publisher("pub", { adapter: new RedisPubSubAdapter({ host, port }) });
		const adapter = new RedisPubSubAdapter({ host: "127.0.0.1", port: proxy.port, usePatterns: true });
		const subscriber = new Subscriber("sub", { adapter, autoSubscribe: false });
		const prefix = uniq("t");
		proxy.cutBehind('"cut"\r\n*4');
		const result = await scenario({ name: "s", components: [publisher, subscriber] }).run(
			testCase("t", (test) => {
				test.use(subscriber).subscribe([`${prefix}.*`, `${prefix}.orders.*`]);
				test.use(publisher).publish(`${prefix}.orders.created`, "cut");
				test.use(subscriber).waitMessage(`${prefix}.orders.created`).timeout(5000);
			})
		);
		await proxy.close();
		expect(errorOf(result)).toBe("");
	});

	it("with TLS, a password, and a user who may not call PING", async () => {
		const admin = new RedisAdapter({ host: getRedisConfig().host, port: getRedisConfig().port });
		await admin.init();
		const username = uniq("user");
		await admin.getClient().call("ACL", "SETUSER", username, "on", ">secret", "allchannels", "+@all", "-ping");
		const [key, cert] = ["key.pem", "cert.pem"].map((file) => readFileSync(path.join(TLS_DIR, file)));
		const proxy = await startByteProxy(getRedisConfig(), { tls: { key, cert } });
		try {
			const redisOptions = { host: "127.0.0.1", username, password: "secret", tls: { ca: cert, checkServerIdentity } };
			await using connection = await connect(several, { port: proxy.port, redisOptions });
			for (let i = 0; i < 3; i++) await connection.first("orders.created", 1);
			await expect.poll(() => connection.got).toEqual(Array(3).fill("orders.created 1: orders.* * orders.created"));
		} finally {
			await admin.getClient().call("ACL", "DELUSER", username);
			await Promise.all([admin.dispose(), proxy.close()]);
		}
	});
});
