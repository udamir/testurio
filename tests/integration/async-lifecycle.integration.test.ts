/**
 * Connections of AsyncClient and AsyncServer from one test case to the next.
 */

import { type AsyncServer, scenario, testCase } from "testurio";
import { describe, expect, it } from "vitest";
import {
	type AsyncTestProtocol,
	newAddress,
	newChain,
	newClient,
	newPair,
	newServer,
	runAll,
} from "../helpers/async-pairs";
import { errorOf, expectCleanEnd } from "../helpers/clean-end";
import { MemoryProtocol } from "../helpers/memory-protocol";
import { pause } from "../helpers/pause";

const any = { matcher: () => true };

describe("what a test case leaves behind", () => {
	it("T-SCN-23: links, hooks and connections end with their test case", async () => {
		const { address, server, client: ofA } = await newPair();
		const ofB = newClient("ofB", address);
		const received: string[] = [];
		const left: unknown[] = [];

		const result = await runAll(
			[server, ofA, ofB],
			testCase("A leaves its connection open", (test) => {
				test.use(server).onConnection("l");
				test.use(server).onDisconnect("l", () => {
					received.push("disconnect handler of A");
				});
				test.use(ofA).connect();
				test.use(server).sendEvent("l", "pong", { n: 1 });
				test.use(ofA).waitEvent("pong", any).timeout(1000);
			}),
			testCase("B uses the same name", (test) => {
				left.push(...server.getAllHooks());
				test
					.use(ofA)
					.onEvent("pong")
					.assert(() => {
						received.push("client of A");
					});
				test
					.use(ofB)
					.onEvent("pong")
					.assert(() => {
						received.push("client of B");
					});
				test.use(server).onConnection("l");
				test.use(ofB).connect();
				test.use(server).sendEvent("l", "pong", { n: 2 });
				test.use(ofB).waitEvent("pong", any).timeout(1000);
				test.use(ofA).sendMessage("ping", { n: 3 });
			})
		);

		expect(received).toEqual(["client of B"]);
		expect(left).toEqual([]);
		// The connection of A was closed
		expect(result.testCases[1].failure).toMatchObject({ code: "ERR_NOT_CONNECTED", component: "cli" });
	});

	it("T-ASY-04: a client with autoConnect is connected again at the start of the next test case", async () => {
		const address = await newAddress();
		const [server, client] = [newServer("srv", address), newClient("cli", address, { autoConnect: true })];

		const result = await runAll(
			[server, client],
			testCase("disconnects", (test) => test.use(client).disconnect()),
			testCase("sends", (test) => {
				test.use(client).sendMessage("ping", { n: 1 });
				test.use(server).waitMessage("ping", any).timeout(1000);
			})
		);

		expect(result.passed, errorOf(result, "sends")).toBe(true);
	});

	it("T-ASY-13: a handler that still sleeps sends nothing into the next test case", async () => {
		const address = await newAddress();
		const [server, client] = [newServer("srv", address), newClient("cli", address, { autoConnect: true })];
		const received: number[] = [];
		const startTime = Date.now();

		const result = await runAll(
			[server, client],
			testCase("sleeps", (test) => {
				test
					.use(server)
					.onMessage("ping")
					.delay(1500)
					.mockEvent("pong", ({ n }) => ({ n }));
				test.use(client).sendMessage("ping", { n: 1 });
				pause(test, 50);
			}),
			testCase("listens", (test) => {
				test
					.use(client)
					.onEvent("pong")
					.assert(({ n }) => {
						received.push(n);
					});
				test
					.use(server)
					.onMessage("ask")
					.mockEvent("pong", ({ n }) => ({ n }));
				test.use(client).sendMessage("ask", { n: 2 });
				pause(test, 600);
			})
		);

		expect(result.passed, errorOf(result)).toBe(true);
		expect(received).toEqual([2]);
		expect(Date.now() - startTime).toBeGreaterThan(1500);
	});
});

describe("start of a client", () => {
	it("T-ASY-03: servers start first, proxies from the backend on, clients last; the stop is reversed", async () => {
		const [first, second, third] = [await newAddress(), await newAddress(), await newAddress()];
		const client = newClient("client", third, { autoConnect: true });
		const outer = newServer("outer", third, { targetAddress: second });
		const inner = newServer("inner", second, { targetAddress: first });
		const backend = newServer("backend", first);
		const components = [client, outer, inner, backend];
		const order: string[] = [];
		for (const component of components) {
			const { start, stop } = component;
			component.start = async () => {
				order.push(`start ${component.name}`);
				await start.call(component);
			};
			component.stop = async () => {
				order.push(`stop ${component.name}`);
				await stop.call(component);
			};
		}

		await runAll(
			components,
			testCase("uses all", (test) => {
				for (const component of components) test.use<unknown>(component);
				pause(test, 1);
			})
		);

		const started = ["backend", "inner", "outer", "client"];
		expect(order).toEqual([
			...started.map((name) => `start ${name}`),
			...started.toReversed().map((name) => `stop ${name}`),
		]);
	});

	it("T-ASY-05: autoConnect to a server that is down fails with the name of the client", async () => {
		const client = newClient("cli", await newAddress(), { autoConnect: true });
		const inner = newClient("inner", await newAddress(), { autoConnect: true });
		const sends = testCase("sends", (test) => test.use(inner).sendMessage("ping", { n: 1 }));

		const result = await scenario({ name: "down" }).run(sends);
		const ofScenario = await scenario({ name: "down", components: [client] }).run(sends);

		expectCleanEnd(client, inner);
		expect(result.testCases[0].failure).toMatchObject({ code: "ERR_CONNECT" });
		expect(errorOf(result)).toContain('AsyncClient "inner" could not connect to 127.0.0.1:');
		expect(ofScenario.testCases[0].failure).toMatchObject({ code: "ERR_CONNECT" });
	});

	it.each([
		["async", async () => ({ name: "late" })],
		["synchronous", () => ({ name: "late" })],
	])("T-ASY-15: connect() waits for its %s factory", async (_, factory) => {
		const address = await newAddress();
		const protocol = new MemoryProtocol();
		const server = newServer("srv", address, { protocol });
		const client = newClient("cli", address, { protocol });
		let seen: unknown;

		const result = await runAll(
			[server, client],
			testCase("connects", (test) => {
				test.use(server).onConnection("l", {
					matcher: (context) => {
						seen = context;
						return true;
					},
				});
				test.use(client).connect(factory);
				test.use(server).sendEvent("l", "pong", { n: 1 });
				test.use(client).waitEvent("pong", any).timeout(1000);
			})
		);

		expect(result.passed, errorOf(result)).toBe(true);
		expect(seen).toEqual({ name: "late" });
	});

	it("T-ASY-16: a client and a proxy find a server on port 0 by a function", async () => {
		const protocol = new MemoryProtocol();
		const onAnyPort = { host: "127.0.0.1", port: 0 };
		const addressOf = (server: AsyncServer<AsyncTestProtocol>) => () => {
			if (!server.address) throw new Error(`${server.name} has not started`);
			return server.address;
		};
		const backend = newServer("backend", onAnyPort, { protocol });
		const proxy = newServer("proxy", onAnyPort, { protocol, targetAddress: addressOf(backend) });
		const client = newClient("cli", onAnyPort, { protocol, targetAddress: addressOf(proxy), autoConnect: true });
		let port: number | undefined;

		const result = await runAll(
			[client, proxy, backend],
			testCase("through the proxy", (test) => {
				test.use(proxy);
				test.use(client).sendMessage("ping", () => {
					port = backend.address?.port;
					return { n: 1 };
				});
				test.use(backend).waitMessage("ping", any).timeout(1000);
			})
		);

		expect(result.passed, errorOf(result)).toBe(true);
		expect(port).toBeGreaterThan(0);
	});
});

describe("connections of a server", () => {
	it.each([
		["onConnection", undefined, { name: "x" }],
		["waitConnection", undefined, { name: "x" }],
		["onConnection", true, {}],
		["waitConnection", true, {}],
	] as const)("T-ASY-11: the matcher of %s gets the context, without one: %s", async (method, withoutContext, expected) => {
		const address = await newAddress();
		// Accepted after the wait has started
		const protocol = new MemoryProtocol({ withoutContext, acceptDelay: 20 });
		const server = newServer("srv", address, { protocol });
		const client = newClient("cli", address, { protocol });
		const contexts: unknown[] = [];

		const result = await runAll(
			[server, client],
			testCase("connects", (test) => {
				const options = {
					matcher: (context: unknown) => {
						contexts.push(context);
						return true;
					},
				};
				if (method === "onConnection") test.use(server).onConnection("l", options);
				test.use(client).connect({ name: "x" });
				if (method === "waitConnection") {
					test
						.use(server)
						.waitConnection("l", options)
						.timeout(1000)
						.assert((context) => {
							contexts.push(context);
						});
				}
				test.use(server).sendEvent("l", "pong", { n: 1 });
			})
		);

		expect(result.passed, errorOf(result)).toBe(true);
		expect(contexts).toEqual(method === "waitConnection" ? [expected, expected] : [expected]);
	});

	it("a connection from before the test case gets its name when it is needed", async () => {
		const address = await newAddress();
		const [server, client] = [newServer("srv", address), newClient("cli", address, { autoConnect: true })];
		const build = (name: string) =>
			testCase(name, (test) => {
				test.use(server).onConnection("l");
				test.use(server).sendEvent("l", "pong", { n: 1 });
				test.use(client).waitEvent("pong", any).timeout(1000);
			});

		const result = await runAll([server, client], build("first"), build("second"));

		expect(result.passed, errorOf(result) || errorOf(result, "second")).toBe(true);
	});

	it("a name that init() gives is there for every test case", async () => {
		const address = await newAddress();
		const [server, client] = [newServer("srv", address), newClient("cli", address)];
		const run = scenario({ name: "common link", components: [server, client] });
		run.init((test) => test.use(server).onConnection("l"));
		const build = (name: string) =>
			testCase(name, (test) => {
				test.use(client).connect();
				test.use(server).sendEvent("l", "pong", { n: 1 });
				test.use(client).waitEvent("pong", any).timeout(1000);
			});

		const result = await run.run([build("first"), build("second")]);

		expect(result.passed, errorOf(result) || errorOf(result, "second")).toBe(true);
	});
});

describe("messages that nobody expects", () => {
	it("T-ASY-14: they are warnings on a mock server and on a client, not on a proxy", async () => {
		const { backend, proxy, client } = await newChain();

		const result = await runAll(
			[backend, proxy, client],
			testCase("silent", (test) => {
				test.use(proxy);
				test.use(backend).onConnection("l");
				test.use(client).connect();
				test.use(client).sendMessage("ping", { n: 1 });
				test.use(client).sendMessage("ping", { n: 2 });
				test.use(client).sendMessage("ask", { n: 3 });
				test.use(backend).waitMessage("ask", any).timeout(1000);
				test.use(backend).sendEvent("l", "pong", { n: 1 });
				pause(test, 100);
			})
		);

		expect(result.passed, errorOf(result)).toBe(true);
		const warnings = result.testCases[0].warnings.map(({ code, details }) => ({ code, ...details }));
		expect(warnings).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ code: "WARN_UNEXPECTED_MESSAGE", component: "backend", operation: "ping", count: 2 }),
				expect.objectContaining({ code: "WARN_UNEXPECTED_MESSAGE", component: "cli", operation: "pong", count: 1 }),
			])
		);
	});
});
