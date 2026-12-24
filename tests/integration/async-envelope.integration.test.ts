/**
 * Messages that cannot be read, on AsyncClient and AsyncServer.
 */

import { WebSocketProtocol } from "@testurio/protocol-ws";
import { type Codec, testCase } from "testurio";
import { describe, expect, it } from "vitest";
import {
	type AsyncService,
	newAddress,
	newClient,
	newPair,
	newProtocol,
	newServer,
	PROTOCOLS,
	runAll,
} from "../helpers/async-pairs";
import { errorOf } from "../helpers/clean-end";

const FRAMES = [null, 5, "x", [], {}, { type: 1 }];
const any = { matcher: () => true };

/** Sends the frame number `n` in place of a message, and a real message for every other number */
const sendingFrames = (frames: string[]): Codec => ({
	name: "frames",
	wireFormat: "text",
	encode: (message) => {
		const { payload } = message as { payload: { n: number } };
		return frames[payload.n] ?? JSON.stringify(message);
	},
	decode: (wire) => JSON.parse(String(wire)),
});

describe("values that are no message", () => {
	it.each(PROTOCOLS)("T-ASY-09: each is reported and the next message arrives, %s", async (protocol) => {
		const address = await newAddress();
		const codec = sendingFrames(FRAMES.map((frame) => JSON.stringify(frame)));
		const server = newServer("srv", address, { protocol: newProtocol(protocol, codec) });
		const client = newClient("cli", address, { protocol: newProtocol(protocol, codec) });

		const result = await runAll(
			[server, client],
			testCase("sends anything", (test) => {
				const [mock, api] = [test.use(server), test.use(client)];
				mock.onConnection("l");
				api.connect();
				FRAMES.forEach((_, n) => {
					api.sendMessage("ping", { n });
					mock.sendEvent("l", "pong", { n });
				});
				api.sendMessage("ping", { n: 7 });
				mock
					.waitMessage("ping", any)
					.timeout(1000)
					.assert(({ n }) => n === 7);
				mock.sendEvent("l", "pong", { n: 8 });
				api
					.waitEvent("pong", any)
					.timeout(1000)
					.assert(({ n }) => n === 8);
			})
		);

		expect(result.testCases[0].steps.every(({ passed }) => passed)).toBe(true);
		expect(result.testCases[0].failure?.error).toMatchObject({
			code: "ERR_MESSAGE_ENVELOPE",
			details: { codec: "frames" },
		});
		for (const [component, kind] of [
			["srv", "AsyncServer"],
			["cli", "AsyncClient"],
		]) {
			const reported = errorOf(result).split(
				`${kind} "${component}" received a message without a type from codec "frames"`
			);
			expect(reported).toHaveLength(FRAMES.length + 1);
		}
		for (const value of ["null", "5", '"x"', "[]", "{}"]) expect(errorOf(result)).toContain(`Received: ${value}\n`);
	});
});

describe("a message that fails while a step waits for it", () => {
	it("T-ASY-10: a timeout lists what could not be decoded", async () => {
		const address = await newAddress();
		const server = newServer("srv", address);
		const client = newClient("cli", address, { protocol: newProtocol("WebSocket", sendingFrames(["{ no json"])) });

		const result = await runAll(
			[server, client],
			testCase("sends nonsense", (test) => {
				test.use(client).connect();
				test.use(client).sendMessage("ping", { n: 0 });
				test.use(server).waitMessage("ping").timeout(100);
			})
		);

		expect(result.testCases[0].failure?.code).toBe("ERR_WAIT_TIMEOUT");
		expect(errorOf(result)).toMatch(/Arrived instead: "unreadable message: /);
		expect(errorOf(result)).toContain("Errors outside of the steps:");
	});

	it.each([
		"message",
		"event",
	])("T-ASY-10: the wait for a %s that does not match its schema fails at once", async (kind) => {
		const address = await newAddress();
		const schemaOf = (parse: (value: unknown) => { n: number }) => ({ parse });
		const strict = schemaOf(() => {
			throw new Error("n must be above 0");
		});
		const protocol = new WebSocketProtocol<AsyncService>({
			schema: { clientMessages: { ping: strict }, serverMessages: { pong: strict } },
		} as never);
		const server = newServer("srv", address, { protocol: kind === "message" ? protocol : newProtocol() });
		const client = newClient("cli", address, { protocol: kind === "event" ? protocol : newProtocol() });

		const result = await runAll(
			[server, client],
			testCase("sends 0", (test) => {
				test.use(server).onConnection("l");
				test.use(client).connect();
				if (kind === "message") {
					test.use(client).sendMessage("ping", { n: 0 });
					test.use(server).waitMessage("ping").timeout(5000);
				} else {
					test.use(server).sendEvent("l", "pong", { n: 0 });
					test.use(client).waitEvent("pong").timeout(5000);
				}
			})
		);

		expect(result.testCases[0].failure?.code).toBe("ERR_VALIDATION");
		expect(errorOf(result)).toContain("Auto-validation failed");
		expect(errorOf(result)).toContain("n must be above 0");
		expect(result.duration).toBeLessThan(2000);
	});

	it("T-ASY-10: an error in the handler of a wait step fails it at once", async () => {
		const { server, client } = await newPair();

		const result = await runAll(
			[server, client],
			testCase("throws", (test) => {
				test.use(client).connect();
				test.use(client).sendMessage("ping", { n: 1 });
				test
					.use(server)
					.waitMessage("ping")
					.timeout(5000)
					.transform(() => {
						throw new Error("handler of the user");
					});
			})
		);

		expect(result.testCases[0].failure).toMatchObject({ code: "ERR_HANDLER_THREW", step: 3 });
		expect(errorOf(result)).toContain("handler of the user");
		expect(result.duration).toBeLessThan(2000);
	});
});
