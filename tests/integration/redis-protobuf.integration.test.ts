/**
 * Redis Pub/Sub with ProtobufCodec: the message on the wire is the one of the .proto file, without anything around it.
 */

import path from "node:path";
import { RedisPubSubAdapter } from "@testurio/adapter-redis";
import { ProtobufCodec } from "@testurio/codec-protobuf";
import Redis from "ioredis";
import * as protobuf from "protobufjs";
import { CodecError, Publisher, Subscriber, scenario, testCase } from "testurio";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getRedisConfig, isRedisAvailable } from "../containers";
import { errorOf } from "../helpers/clean-end";
import { Probe } from "../helpers/probe-component";

const proto = path.resolve(import.meta.dirname, "../proto/mq-events.proto");
const root = await protobuf.load(proto);
const OrderEvent = root.lookupType("testurio.mq.OrderEvent");
const order = { orderId: "o-1", amount: 42, status: "NEW" };
const bytes = Buffer.from(OrderEvent.encode(OrderEvent.fromObject(order)).finish());

const uniq = (prefix: string) => `${prefix}.${Date.now()}${Math.random().toString(36).slice(2, 8)}`;

describe.skipIf(!isRedisAvailable())("Redis Pub/Sub with ProtobufCodec", () => {
	/** Another program */
	let system: Redis;
	const received: Buffer[] = [];
	const address = () => ({ host: getRedisConfig().host, port: getRedisConfig().port });

	beforeAll(() => {
		system = new Redis(address());
	});
	afterAll(() => system.quit());

	const codec = new ProtobufCodec({
		proto,
		bindings: [
			{ match: /^orders\./, type: "testurio.mq.OrderEvent" },
			{ match: /^users\./, type: "testurio.mq.UserEvent" },
		],
	});

	it.each([
		["the exact name", false],
		["a pattern", true],
	])("T-08: %s, in both directions", async (_, usePatterns) => {
		const adapter = new RedisPubSubAdapter({ ...address(), usePatterns });
		const publisher = new Publisher("pub", { adapter, codec });
		const subscriber = new Subscriber("sub", { adapter, codec });
		const probe = new Probe("p");
		const channel = uniq("orders");
		const name = usePatterns ? `${channel.slice(0, -4)}*` : channel;
		const listener = new Redis(address());
		listener.on("messageBuffer", (_channel, message) => received.push(message));
		await listener.subscribe(channel);

		const result = await scenario({ name: "s", components: [publisher, subscriber, probe] }).run(
			testCase("t", (test) => {
				test.use(publisher).publish(channel, order);
				test.use(probe).run("another program sends", () => system.publish(channel, bytes));
				for (let i = 0; i < 2; i++) {
					test
						.use(subscriber)
						.waitMessage(name)
						.assert(({ topic, payload }) => {
							expect({ topic, payload }).toEqual({ topic: channel, payload: order });
							return true;
						});
				}
			})
		);
		expect(result.passed, errorOf(result)).toBe(true);
		await expect.poll(() => received).toHaveLength(2);
		expect(received.splice(0)).toEqual([bytes, bytes]);
		await listener.quit();
	});

	it("bytes that are no message of the type fail the test case with a CodecError", async () => {
		const subscriber = new Subscriber("sub", { adapter: new RedisPubSubAdapter(address()), codec });
		const probe = new Probe("p");
		const channel = uniq("orders");
		const result = await scenario({ name: "s", components: [subscriber, probe] }).run(
			testCase("t", (test) => {
				test.use(subscriber).onMessage(channel);
				test.use(probe).run("another program sends", async () => {
					await system.publish(channel, Buffer.from([0x0a, 0xff]));
					await expect.poll(() => subscriber.getUnhandledErrors()).toHaveLength(1);
				});
			})
		);
		const { failure } = result.testCases[0];
		expect(failure?.code).toBe("ERR_DECODE");
		expect(failure?.error).toBeInstanceOf(CodecError);
	});
});
