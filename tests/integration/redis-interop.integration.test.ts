/**
 * Redis Pub/Sub with programs that do not know testurio, and with the envelope of testurio.
 */

import { RedisPubSubAdapter } from "@testurio/adapter-redis";
import Redis from "ioredis";
import {
	type DefaultTopics,
	Publisher,
	type QueueMessage,
	Subscriber,
	scenario,
	type TestCaseBuilder,
	testCase,
} from "testurio";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getRedisConfig, isRedisAvailable } from "../containers";
import { errorOf } from "../helpers/clean-end";
import { Probe } from "../helpers/probe-component";

type Declare<E extends boolean> = (
	test: TestCaseBuilder,
	pub: Publisher<DefaultTopics, RedisPubSubAdapter<E>>,
	sub: Subscriber<DefaultTopics, RedisPubSubAdapter<E>>,
	channel: string,
	probe: Probe
) => void;

const address = () => ({ host: getRedisConfig().host, port: getRedisConfig().port });
const uniq = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

describe.skipIf(!isRedisAvailable())("Redis Pub/Sub and other programs", () => {
	/** Another program */
	let system: Redis;
	/** What it has received, as text */
	const received: [channel: string, text: string][] = [];
	let listener: Redis;

	beforeAll(async () => {
		const { host, port } = getRedisConfig();
		[system, listener] = [new Redis({ host, port }), new Redis({ host, port })];
		listener.on("pmessage", (_, channel, text) => received.push([channel, text]));
		await listener.psubscribe("interop*");
	});
	afterAll(async () => {
		await Promise.all([system.quit(), listener.quit()]);
	});

	/** A test case with a publisher and a subscriber for one channel */
	async function runWith<E extends boolean>(adapter: RedisPubSubAdapter<E>, declare: Declare<E>) {
		const publisher = new Publisher<DefaultTopics, RedisPubSubAdapter<E>>("pub", { adapter });
		const subscriber = new Subscriber<DefaultTopics, RedisPubSubAdapter<E>>("sub", { adapter });
		const probe = new Probe("p");
		const channel = uniq("interop");
		const result = await scenario({ name: "s", components: [publisher, subscriber, probe] }).run(
			testCase("t", (test) => declare(test, publisher, subscriber, channel, probe))
		);
		const sent = () => received.filter(([name]) => name === channel).map(([, text]) => text);
		return { result, error: errorOf(result), failure: result.testCases[0].failure, channel, sent };
	}

	const plain = new RedisPubSubAdapter(address());
	const envelope = new RedisPubSubAdapter({ ...address(), envelope: true });
	const run = (declare: Declare<false>) => runWith(plain, declare);
	const runEnvelope = (declare: Declare<true>) => runWith(envelope, declare);

	const values: [string, unknown][] = [
		["an object", { orderId: "7", lines: [1, 2] }],
		["an object with a field payload", { payload: { a: 1 }, key: 5 }],
		["a list", [1, "a", null]],
		["a text", "hello"],
		["a number", 0],
		["false", false],
		["null", null],
	];

	it.each(values)("T-07: reads %s that another program sends", async (_, value) => {
		const seen: QueueMessage[] = [];
		const { error, channel } = await run((test, _pub, sub, channel, probe) => {
			test.use(probe).run("another program sends", () => system.publish(channel, JSON.stringify(value)));
			test
				.use(sub)
				.waitMessage(channel)
				.assert((message) => seen.push(message));
		});
		expect(error).toBe("");
		expect(seen).toEqual([
			{ topic: channel, payload: value, metadata: { channel, pattern: undefined, isPattern: false } },
		]);
	});

	it.each(values)("T-07: another program reads %s that testurio sends", async (_, value) => {
		const { error, sent } = await run((test, pub, _sub, channel) => {
			test.use(pub).publish(channel, value);
			test.use(pub).publishBatch(channel, [{ payload: value }, { payload: 2 }]);
		});
		expect(error).toBe("");
		await expect.poll(sent).toEqual([JSON.stringify(value), JSON.stringify(value), "2"]);
	});

	it("T-09: with envelope: true key, headers and time arrive, and the form is that of 0.9", async () => {
		const seen: QueueMessage[] = [];
		const options = { key: "ORD-1", headers: { source: "test" } };
		const { error, channel, sent } = await runEnvelope((test, pub, sub, channel) => {
			test.use(pub).publish(channel, { n: 1 }, options);
			test.use(pub).publishBatch(channel, [{ payload: null, ...options }, { payload: 3 }]);
			for (let i = 0; i < 3; i++) {
				test
					.use(sub)
					.waitMessage(channel)
					.assert((message) => seen.push(message));
			}
		});
		expect(error).toBe("");
		const common = { topic: channel, timestamp: expect.any(Number) };
		expect(seen).toMatchObject([
			{ ...common, payload: { n: 1 }, ...options },
			{ ...common, payload: null, ...options },
			{ ...common, payload: 3, key: undefined, headers: undefined },
		]);
		for (const { timestamp = 0 } of seen) expect(Math.abs(Date.now() - timestamp)).toBeLessThan(5000);
		await expect.poll(sent).toHaveLength(3);
		expect(JSON.parse(sent()[0])).toEqual({ payload: { n: 1 }, ...options, timestamp: seen[0].timestamp });
	});

	it("T-09: with envelope: true the time is a number, also from a codec that reads large numbers as text", async () => {
		const { error } = await runEnvelope((test, _pub, sub, channel, probe) => {
			test
				.use(probe)
				.run("another program sends", () => system.publish(channel, '{"payload":1,"timestamp":"1798277297000"}'));
			test
				.use(sub)
				.waitMessage(channel)
				.assert(({ timestamp }) => timestamp === 1_798_277_297_000);
		});
		expect(error).toBe("");
	});

	it.each([
		["an object", '{"orderId":"7"}'],
		["null", "null"],
		["a list", '["payload"]'],
		["a text", '"payload"'],
		["a payload without a time", '{"payload":1}'],
		["a time that is none", '{"payload":1,"timestamp":"now"}'],
		["a key that is no text", '{"payload":1,"key":5,"timestamp":1}'],
		["a header that is no text", '{"payload":1,"headers":{"a":1},"timestamp":1}'],
	])("T-09: with envelope: true %s of another program is an error of the message", async (_, text) => {
		const { error, result } = await runEnvelope((test, _pub, sub, channel, probe) => {
			test.use(sub).onMessage(channel);
			test.use(probe).run("another program sends", async () => {
				await system.publish(channel, text);
				await expect.poll(() => sub.getUnhandledErrors()).toHaveLength(1);
			});
		});
		expect(result.testCases[0].failure?.code).toBe("ERR_DECODE");
		expect(error).toContain("the message is not in the form { payload, key, headers, timestamp } of envelope: true");
	});

	it.each([
		["key", { key: "ORD-1" }, '"ORD-1"'],
		["headers", { headers: { a: "1" } }, '{\n  "a": "1"\n}'],
	])("T-09: %s needs envelope: true", async (name, options, value) => {
		const text = (path: string, method: string) =>
			`Invalid option "${path}" for ${method}() of RedisPubSubAdapter: expected nothing, because Redis Pub/Sub has no keys and headers, received ${value}.\n  Fix: remove it, or set envelope: true when a Subscriber of testurio reads the message.`;

		const single = await run((test, pub, _, channel) => test.use(pub).publish(channel, 1, options as never));
		expect(single.failure?.code).toBe("ERR_INVALID_OPTION");
		expect(single.error).toContain(text(name, "publish"));

		const batch = await run((test, pub, _, channel) =>
			test.use(pub).publishBatch(channel, [{ payload: 1 }, { payload: 2, ...(options as object) }])
		);
		expect(batch.error).toContain(text(`messages[1].${name}`, "publishBatch"));
		expect([...single.sent(), ...batch.sent()]).toEqual([]);
	});

	it("T-09: options without a value are none", async () => {
		const { error, sent } = await run((test, pub, _, channel) => {
			test.use(pub).publish(channel, 1, { key: undefined, headers: undefined });
			test.use(pub).publish(channel, 2, {});
		});
		expect(error).toBe("");
		await expect.poll(sent).toEqual(["1", "2"]);
	});

	it("T-09: without the option a message of testurio 0.9 is read with its envelope", async () => {
		const old = { payload: { n: 1 }, timestamp: 1 };
		const { error } = await run((test, _pub, sub, channel, probe) => {
			test.use(probe).run("testurio 0.9 sends", () => system.publish(channel, JSON.stringify(old)));
			test
				.use(sub)
				.waitMessage(channel)
				.assert((message) => {
					const metadata = { channel: message.topic, pattern: undefined, isPattern: false };
					expect(message).toEqual({ topic: message.topic, payload: old, metadata });
					return true;
				});
		});
		expect(error).toBe("");
	});
});
