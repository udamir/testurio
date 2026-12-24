/**
 * What an asynchronous proxy sends on, and in which order.
 */

import { type AsyncServerHookBuilder, type TestCaseBuilder, testCase } from "testurio";
import { describe, expect, it } from "vitest";
import { newAddress, newChain, newClient, newProtocol, newServer, PROTOCOLS, runAll } from "../helpers/async-pairs";
import { errorOf } from "../helpers/clean-end";
import { MemoryProtocol } from "../helpers/memory-protocol";
import { pause } from "../helpers/pause";

type Payload = { n: number };
type Hook = AsyncServerHookBuilder<Payload>;

/** One message "ping" from the client through a proxy with this hook. */
async function sendThrough(protocol: (typeof PROTOCOLS)[number], build: (hook: Hook) => unknown) {
	const { backend, proxy, client } = await newChain(protocol);
	const [atBackend, atClient]: [number[], number[]] = [[], []];
	const result = await runAll(
		[backend, proxy, client],
		testCase("one message", (test) => {
			const api = test.use(client);
			build(test.use(proxy).onMessage("ping"));
			test
				.use(backend)
				.onMessage("ping")
				.assert(({ n }) => {
					atBackend.push(n);
				});
			api.onEvent("pong").assert(({ n }) => {
				atClient.push(n);
			});
			api.connect();
			api.sendMessage("ping", { n: 1 });
			// Behind the first message, on the same way
			test
				.use(proxy)
				.onMessage("ask")
				.mockEvent("news", ({ n }) => ({ n }));
			api.sendMessage("ask", { n: 2 });
			api.waitEvent("news").timeout(1000);
			pause(test, 20);
		})
	);
	return { result, atBackend, atClient };
}

describe("what a proxy sends on", () => {
	const forwarding: Array<[string, (hook: Hook) => unknown, number]> = [
		["no handler", () => {}, 1],
		["assert()", (hook) => hook.assert(({ n }) => n === 1), 1],
		["transform()", (hook) => hook.transform(({ n }) => ({ n: n + 10 })), 11],
	];
	const cases = PROTOCOLS.flatMap((protocol) =>
		forwarding.map(([name, build, expected]) => ({ protocol, name, build, expected }))
	);

	it.each(cases)("T-HOK-12: a hook with $name forwards, $protocol", async ({ protocol, build, expected }) => {
		const { result, atBackend } = await sendThrough(protocol, build);

		expect(result.passed, errorOf(result)).toBe(true);
		expect(atBackend).toEqual([expected]);
	});

	it.each<[string, (hook: Hook) => unknown, number[], number[]]>([
		["drop()", (hook) => hook.drop(), [], []],
		["mockEvent()", (hook) => hook.mockEvent("pong", ({ n }) => ({ n: n + 100 })), [], [101]],
		["proxy()", (hook) => hook.proxy(), [1], []],
		["proxy(fn)", (hook) => hook.proxy(({ n }) => ({ n: n + 10 })), [11], []],
	])("T-HOK-13: a hook with %s decides", async (_, build, backend, client) => {
		const { result, atBackend, atClient } = await sendThrough("WebSocket", build);

		expect(result.passed, errorOf(result)).toBe(true);
		expect({ atBackend, atClient }).toEqual({ atBackend: backend, atClient: client });
	});

	it("T-HOK-14: a failed assert() fails the test case, but not the other side", async () => {
		const { result, atBackend } = await sendThrough("WebSocket", (hook) => hook.assert("n is 5", ({ n }) => n === 5));

		expect(result.passed).toBe(false);
		expect(errorOf(result)).toContain("Assertion failed: n is 5");
		expect(atBackend).toEqual([1]);
	});
});

describe("order of the messages", () => {
	it.each(PROTOCOLS)("T-ASY-06: a hook that delays the first message keeps the order, %s", async (protocol) => {
		const { backend, proxy, client } = await newChain(protocol);
		const [messages, events]: [number[], number[]] = [[], []];

		const result = await runAll(
			[backend, proxy, client],
			testCase("three each way", (test) => {
				const [mock, middle, api] = [test.use(backend), test.use(proxy), test.use(client)];
				const isFirst = { matcher: ({ n }: Payload) => n === 1 };
				mock.onConnection("link");
				mock.onMessage("ping").assert(({ n }) => {
					messages.push(n);
				});
				api.onEvent("pong").assert(({ n }) => {
					events.push(n);
				});
				middle.onMessage("ping", isFirst).delay(50);
				middle.onEvent("pong").delay(() => (events.length === 0 ? 50 : 0));
				api.connect();
				for (const n of [1, 2, 3]) api.sendMessage("ping", { n });
				mock.waitMessage("ping", { matcher: ({ n }) => n === 3 }).timeout(1000);
				for (const n of [1, 2, 3]) mock.sendEvent("link", "pong", { n });
				api.waitEvent("pong", { matcher: ({ n }) => n === 3 }).timeout(1000);
			})
		);

		expect(result.passed, errorOf(result)).toBe(true);
		expect({ messages, events }).toEqual({ messages: [1, 2, 3], events: [1, 2, 3] });
	});

	it("T-ASY-07: a delay on one connection does not slow another one down", async () => {
		const { address, backend, proxy, client: slow } = await newChain();
		const fast = newClient("fast", address);

		const result = await runAll(
			[backend, proxy, slow, fast],
			testCase("two clients", (test) => {
				const clients = [test.use(slow), test.use(fast)];
				for (const client of clients) client.connect();
				test
					.use(proxy)
					.onMessage("ping", { matcher: ({ n }) => n === 1 })
					.delay(200);
				clients.forEach((client, index) => {
					client.sendMessage("ping", { n: index + 1 });
				});
				test
					.use(backend)
					.waitMessage("ping", { matcher: ({ n }) => n === 2 })
					.timeout(1000);
			})
		);

		expect(result.passed, errorOf(result)).toBe(true);
		expect(result.testCases[0].steps.find((step) => step.type === "waitMessage")?.duration).toBeLessThan(100);
	});

	it("T-ASY-08: a drop, an error and the end of the connection do not disturb the queue", async () => {
		const { backend, proxy, client } = await newChain();
		const arrived: string[] = [];

		const result = await runAll(
			[backend, proxy, client],
			testCase("closes with messages in the queue", (test) => {
				const [mock, middle, api] = [test.use(backend), test.use(proxy), test.use(client)];
				const only = (expected: number) => ({ matcher: ({ n }: Payload) => n === expected });
				mock.onConnection("link");
				mock.onMessage("ping").assert(({ n }) => {
					arrived.push(`ping ${n}`);
				});
				mock.onDisconnect("link", () => {
					arrived.push("end");
				});
				middle.onMessage("ping", only(1)).delay(50);
				middle.onMessage("ping", only(2)).drop();
				middle.onMessage("ping", only(3)).transform(() => {
					throw new Error("hook of 3");
				});
				api.connect();
				for (const n of [1, 2, 3, 4]) api.sendMessage("ping", { n });
				api.disconnect();
				mock.waitDisconnect("link").timeout(1000);
			})
		);

		expect(errorOf(result)).toContain("hook of 3");
		expect(arrived).toEqual(["ping 1", "ping 3", "ping 4", "end"]);
	});
});

describe("backend of a proxy", () => {
	it("a backend that cannot be reached ends the client and fails the test case", async () => {
		const address = await newAddress();
		const proxy = newServer("proxy", address, { targetAddress: await newAddress() });
		const client = newClient("cli", address);

		const result = await runAll(
			[proxy, client],
			testCase("nobody behind the proxy", (test) => {
				test.use(proxy);
				test.use(client).connect();
				test.use(client).waitDisconnect().timeout(1000);
			})
		);

		expect(result.testCases[0].failure?.code).toBe("ERR_UPSTREAM");
		expect(errorOf(result)).toContain("ECONNREFUSED");
	});

	it("a ring that a function closes is refused", async () => {
		const [first, second] = [await newAddress(), await newAddress()];
		const a = newServer("a", first, { targetAddress: () => second });
		const b = newServer("b", second, { protocol: newProtocol(), targetAddress: first });
		const client = newClient("cli", first);

		const result = await runAll(
			[a, b, client],
			testCase("around", (test) => {
				test.use(a);
				test.use(b);
				test.use(client).connect();
				test.use(client).waitDisconnect().timeout(1000);
			})
		);

		expect(result.testCases[0].failure?.code).toBe("ERR_PROXY_LOOP");
		expect(errorOf(result)).toContain("a (127.0.0.1:");
	});
});

describe("the end of a test case", () => {
	it("a message that is waiting when its test case ends is not sent on", async () => {
		const address = await newAddress();
		const protocol = new MemoryProtocol();
		const backendAddress = await newAddress();
		const backend = newServer("backend", backendAddress, { protocol });
		const proxy = newServer("proxy", address, { protocol, targetAddress: backendAddress });
		const client = newClient("cli", address, { protocol, autoConnect: true });
		const arrived: number[] = [];
		const listen = (test: TestCaseBuilder) =>
			test
				.use(backend)
				.onMessage("ping")
				.assert(({ n }) => {
					arrived.push(n);
				});

		const result = await runAll(
			[backend, proxy, client],
			testCase("ends too early", (test) => {
				listen(test);
				test.use(proxy).onMessage("ping").delay(5000);
				test.use(client).sendMessage("ping", { n: 1 });
				pause(test, 20);
			}),
			testCase("the next one", (test) => {
				listen(test);
				test.use(proxy);
				test.use(client).sendMessage("ping", { n: 2 });
				test
					.use(backend)
					.waitMessage("ping", { matcher: ({ n }) => n === 2 })
					.timeout(1000);
			})
		);

		expect(result.passed, errorOf(result)).toBe(true);
		expect(arrived).toEqual([2]);
	});
});
