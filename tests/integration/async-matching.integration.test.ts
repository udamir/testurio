/**
 * Which hooks of AsyncClient and AsyncServer get a message.
 */

import { testCase } from "testurio";
import { describe, expect, it } from "vitest";
import { newAddress, newClient, newPair, newServer, PROTOCOLS, runAll, runParallel } from "../helpers/async-pairs";
import { errorOf } from "../helpers/clean-end";
import { MemoryProtocol } from "../helpers/memory-protocol";
import { pause } from "../helpers/pause";

describe("hook and wait step for one message", () => {
	it.each(
		PROTOCOLS.flatMap((protocol) => [true, false].map((hookFirst) => ({ protocol, hookFirst })))
	)("T-HOK-06: both get it, $protocol, hook first: $hookFirst", async ({ protocol, hookFirst }) => {
		const { server, client } = await newPair(protocol);
		const seen: string[] = [];

		const result = await runAll(
			[server, client],
			testCase("message and event", (test) => {
				const [mock, api] = [test.use(server), test.use(client)];
				const onMessage = () => mock.onMessage("ping").assert(({ n }) => seen.push(`message ${n}`));
				const onEvent = () => api.onEvent("pong").assert(({ n }) => seen.push(`event ${n}`));
				mock.onConnection("link");
				api.connect();
				if (hookFirst) onMessage();
				api.sendMessage("ping", { n: 1 });
				mock.waitMessage("ping", { matcher: () => true }).timeout(1000);
				if (!hookFirst) onMessage();
				if (hookFirst) onEvent();
				mock.sendEvent("link", "pong", { n: 2 });
				api.waitEvent("pong", { matcher: () => true }).timeout(1000);
				if (!hookFirst) onEvent();
			})
		);

		expect(result.passed, errorOf(result)).toBe(true);
		expect(seen).toEqual(["message 1", "event 2"]);
	});
});

describe("mocks of parallel test cases", () => {
	it("T-HOK-10: two mocks for one message are refused when they are registered", async () => {
		const { server, client } = await newPair();
		const mocking = (name: string) =>
			testCase(name, (test) => {
				test
					.use(server)
					.onMessage("ping")
					.mockEvent("pong", ({ n }) => ({ n }));
			});

		const result = await runParallel([server, client], mocking("first"), mocking("second"));

		expect(result.passed).toBe(false);
		expect(result.testCases.map(({ failure }) => failure?.code)).toEqual([
			"ERR_OVERLAPPING_MOCK",
			"ERR_OVERLAPPING_MOCK",
		]);
		expect(errorOf(result, "first")).toContain('"first" and "second"');
	});

	it("T-HOK-10: matchers that both accept one message are refused when it arrives", async () => {
		const { server, client } = await newPair();
		const mocking = (name: string, accepts: (n: number) => boolean) =>
			testCase(name, (test) => {
				test
					.use(server)
					.onMessage("ping", { matcher: ({ n }) => accepts(n) })
					.mockEvent("pong", ({ n }) => ({ n }));
				if (name !== "sends") {
					pause(test, 100);
					return;
				}
				const api = test.use(client);
				api.connect();
				api.sendMessage("ping", { n: 1 });
				api.waitEvent("pong", { matcher: ({ n }) => n === 1 }).timeout(1000);
				api.sendMessage("ping", { n: 2 });
				api.waitEvent("pong", { matcher: ({ n }) => n === 2 }).timeout(100);
			});

		const result = await runParallel(
			[server, client],
			mocking("sends", (n) => n <= 2),
			mocking("listens", (n) => n >= 2)
		);

		const sender = result.testCases.find(({ name }) => name === "sends");
		// The first message had one owner only
		expect(sender?.steps.find((step) => step.type === "waitEvent")?.passed).toBe(true);
		expect(errorOf(result, "sends")).toContain('both handle message "ping"');
	});
});

describe("many connections", () => {
	it("T-ASY-12: 1000 clients, each with a link and a filtered hook, get what a linear search gives", async () => {
		const address = await newAddress();
		const protocol = new MemoryProtocol();
		const server = newServer("srv", address, { protocol });
		const clients = Array.from({ length: 1000 }, (_, i) => newClient(`client-${i}`, address, { protocol }));
		const received = new Map<string, number[]>();
		const note = (link: string, n: number) => received.set(link, [...(received.get(link) ?? []), n]);

		const result = await runAll(
			[server, ...clients],
			testCase("everybody sends", (test) => {
				const mock = test.use(server);
				const connections = clients.map((client) => test.use(client));
				connections.forEach((client, i) => {
					mock.onConnection(`link-${i}`, { matcher: (context) => Object(context).name === `c-${i}` });
					mock.onMessage("ping", { linkId: `link-${i}` }).assert(({ n }) => {
						note(`link-${i}`, n);
					});
					client.connect(() => ({ name: `c-${i}` }));
				});
				// Not in the order of the connections
				connections.toReversed().forEach((client, i) => {
					client.sendMessage("ping", { n: 999 - i });
				});
				mock.sendEvent("link-500", "pong", { n: 500 });
				connections[500].waitEvent("pong", { matcher: ({ n }) => n === 500 }).timeout(1000);
			})
		);

		expect(result.passed, errorOf(result)).toBe(true);
		const linear = clients.map((_, i) => [`link-${i}`, [i]]);
		expect(Object.fromEntries(received)).toEqual(Object.fromEntries(linear));
	});
});
