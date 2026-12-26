/**
 * Redis Pub/Sub with patterns: which hooks get a message, and by which name.
 */

import { RedisAdapter, RedisPubSubAdapter, type RedisPubSubMessage } from "@testurio/adapter-redis";
import { type HookMessage, Publisher, Subscriber, type SubscriberStepBuilder, scenario, testCase } from "testurio";
import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import { getRedisConfig, isRedisAvailable } from "../containers";
import { errorOf } from "../helpers/clean-end";
import { Probe } from "../helpers/probe-component";
import { cutConnections } from "../helpers/redis-client";

const uniq = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

interface Case {
	/** Names below a prefix of the test */
	hooks: string[];
	subscribe?: string[];
	/** Channels of the messages */
	send?: string[];
	schema?: Record<string, z.ZodType>;
	steps?: (sub: SubscriberStepBuilder, prefix: string) => void;
}

describe.skipIf(!isRedisAvailable())("Topics of Redis Pub/Sub", () => {
	/** Publishes to a test case with a hook for each name. Returns what the hooks got. */
	async function deliver({ hooks, subscribe, send = ["orders.created"], schema = {}, steps }: Case) {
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
					sub.onMessage(`${prefix}.${hook}`).assert((message) => got.push({ hook, message }));
				}
				sub.onMessage(`${prefix}-last`).assert(() => {
					isDone = true;
					return true;
				});
				if (subscribe) sub.subscribe([...subscribe.map((name) => `${prefix}.${name}`), `${prefix}-last`]);
				for (const channel of send) test.use(publisher).publish(`${prefix}.${channel}`, { n: 1 });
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
			error: errorOf(result),
		};
	}

	const names = ["*", "orders.*", "orders.created"];
	it.each([
		[names[0], names[1], names[2]],
		[names[2], names[1], names[0]],
		[names[1], names[2], names[0]],
	])("T-02: hooks %s, %s and %s each get one message with its real channel", async (...hooks) => {
		expect(await deliver({ hooks })).toEqual({
			byHook: names,
			topics: ["orders.created"],
			patterns: names,
			error: "",
		});
	});

	it("T-02: a hook for the channel of a message that came for a pattern", async () => {
		expect(await deliver({ subscribe: ["orders.*"], hooks: ["orders.created"] })).toEqual({
			byHook: ["orders.created"],
			topics: ["orders.created"],
			patterns: ["orders.*"],
			error: "",
		});
	});

	it.each([
		["two patterns: twice", ["*", "orders.*"], 2],
		["also the channel: once", names, 1],
	])("T-02: subscribed to %s", async (_, subscribe, times) => {
		const { byHook, error } = await deliver({ subscribe, hooks: ["orders.created"] });
		expect(error).toBe("");
		expect(byHook).toEqual(Array(times).fill("orders.created"));
	});

	it("T-02: two waits with overlapping names may share the message", async () => {
		const { error } = await deliver({
			hooks: [],
			steps: (sub, prefix) => {
				sub.waitMessage(`${prefix}.orders.*`).timeout(1000);
				sub.waitMessage(`${prefix}.orders.created`).timeout(1000);
			},
		});
		expect(error).toBe("");
	});

	it("T-04: each copy of a message is checked by the schema of its own pattern, unless the channel has one", async () => {
		const [number, text] = [z.object({ n: z.number() }), z.object({ n: z.string() })];
		const hooks = ["*", "orders.*"];
		const byPattern = await deliver({ hooks, schema: { "*": number, "orders.*": text } });
		expect(byPattern.byHook).toEqual(["*"]);
		expect(byPattern.error).toMatch(
			/\.orders\.created" \(schema of "t-[^"]+\.orders\.\*"\) of Subscriber "sub" does not match/
		);
		const byChannel = await deliver({ hooks, schema: { "orders.*": text, "orders.created": number } });
		expect(byChannel).toMatchObject({ byHook: hooks, error: "" });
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

	it("after a reconnect a message for a pattern comes once, with the same names", async () => {
		const { host, port } = getRedisConfig();
		const name = uniq("connection");
		const adapter = new RedisPubSubAdapter({ host, port, usePatterns: true, name });
		const admin = new RedisAdapter({ host, port });
		await admin.init();
		const [publisher, subscriber] = [await adapter.createPublisher(), await adapter.createSubscriber()];
		const prefix = uniq("t");
		const seen: unknown[] = [];
		let isLost = false;
		subscriber.onDisconnect(() => {
			isLost = true;
		});
		subscriber.onMessage(async (topic, { payload }, names) => seen.push([topic, names, payload]) > 0);
		await subscriber.subscribe(`${prefix}.*`);

		await cutConnections(admin.getClient(), name);
		await expect.poll(() => isLost).toBe(true);
		await expect.poll(async () => Object(await publisher.publish(`${prefix}.probe`, "")).receivers).toBe(1);
		await expect.poll(() => seen).toHaveLength(1);
		seen.length = 0;
		await publisher.publish(`${prefix}.created`, "again");
		await publisher.publish(`${prefix}.last`, "last");
		await expect.poll(() => seen).toHaveLength(2);
		expect(seen[0]).toEqual([`${prefix}.created`, [`${prefix}.*`], "again"]);

		await subscriber.close();
		await Promise.all([adapter.dispose(), admin.dispose()]);
	});
});
