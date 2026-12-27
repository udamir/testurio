/**
 * Mistakes in the use of AsyncClient and AsyncServer: a clear error at once, not a hang or only a timeout.
 */

import {
	type AsyncServerOptions,
	DataSource,
	type IAsyncClientAdapter,
	scenario,
	type TestCaseBuilder,
	testCase,
} from "testurio";
import { createDeferred } from "testurio/internal";
import { describe, expect, it } from "vitest";
import {
	type AsyncTestProtocol,
	newAddress,
	newClient,
	newPair,
	newProtocol,
	newServer,
	runAll,
	runParallel,
} from "../helpers/async-pairs";
import { errorOf, expectCleanEnd } from "../helpers/clean-end";
import { MemoryProtocol } from "../helpers/memory-protocol";
import { pause } from "../helpers/pause";
import { createFakeAdapter } from "../mocks/fakeDSAdapter";

const any = { matcher: () => true };

/** A server and a client whose connections have a name */
async function namedPair(...names: string[]) {
	const address = await newAddress();
	const protocol = new MemoryProtocol();
	const clients = names.map((name) => newClient(name, address, { protocol }));
	return { server: newServer("srv", address, { protocol }), clients };
}

describe("links", () => {
	it.each<[string, (test: TestCaseBuilder, server: Awaited<ReturnType<typeof newPair>>["server"]) => unknown]>([
		["sendEvent", (test, server) => test.use(server).sendEvent("nope", "pong", { n: 1 })],
		["disconnect", (test, server) => test.use(server).disconnect("nope")],
		["waitDisconnect", (test, server) => test.use(server).waitDisconnect("nope")],
		["onDisconnect", (test, server) => test.use(server).onDisconnect("nope", () => {})],
		["onMessage", (test, server) => test.use(server).onMessage("ping", { linkId: "nope" })],
	])("T-USE-55: %s() with a name that no step gives fails at once", async (method, build) => {
		const { server, client } = await newPair();

		const result = await runAll(
			[server, client],
			testCase("typo", (test) => {
				test.use(server).onConnection("known");
				test.use(client).connect();
				build(test, server);
			})
		);

		expect(result.testCases[0].failure?.code).toBe("ERR_LINK_UNKNOWN");
		expect(errorOf(result)).toContain('no connection is linked as "nope". Links: known.');
		expect(errorOf(result)).toContain(method);
		// No step ran
		expect(result.testCases[0].steps.map(({ status }) => status)).not.toContain("passed");
		expect(result.duration).toBeLessThan(1000);
	});

	it("T-USE-56: two open connections for one name are refused", async () => {
		const { server, clients } = await namedPair("one", "two");

		const result = await runAll(
			[server, ...clients],
			testCase("both connect", (test) => {
				test.use(server).onConnection("l");
				for (const client of clients) test.use(client).connect();
				pause(test, 20);
			})
		);

		expect(result.testCases[0].failure?.code).toBe("ERR_LINK_DUPLICATE");
		expect(errorOf(result)).toContain('match the link "l"');
	});

	it("T-USE-56: parallel test cases with one name get their own disconnect handler", async () => {
		const { server, clients } = await namedPair("one", "two");
		const ended: string[] = [];

		const result = await runParallel(
			[server, ...clients],
			...clients.map((client) =>
				testCase(client.name, (test) => {
					test.use(server).onConnection("l", { matcher: (context) => Object(context).name === client.name });
					test.use(server).onDisconnect("l", () => {
						ended.push(client.name);
					});
					test.use(client).connect(() => ({ name: client.name }));
					pause(test, client.name === "one" ? 10 : 30);
					test.use(client).disconnect();
					test.use(server).waitDisconnect("l").timeout(1000);
				})
			)
		);

		expect(result.passed, errorOf(result, "one") || errorOf(result, "two")).toBe(true);
		expect(ended).toEqual(["one", "two"]);
	});

	it("T-USE-57: a broadcast that reaches nobody is a warning", async () => {
		const { server } = await newPair();

		const result = await runAll(
			[server],
			testCase("alone", (test) => test.use(server).broadcast("news", { n: 1 }))
		);

		expect(result.passed).toBe(true);
		expect(result.testCases[0].warnings).toMatchObject([
			{ code: "WARN_NO_RECEIVER", details: { component: "srv", method: "broadcast", operation: "news" } },
		]);
	});

	it("T-USE-57: sendEvent() to a client that has gone tells which one", async () => {
		const { server, client } = await newPair();

		const result = await runAll(
			[server, client],
			testCase("too late", (test) => {
				test.use(server).onConnection("l");
				test.use(client).connect();
				test.use(client).disconnect();
				test.use(server).waitDisconnect("l").timeout(1000);
				test.use(server).sendEvent("l", "pong", { n: 1 });
			})
		);

		expect(result.testCases[0].failure?.code).toBe("ERR_NOT_CONNECTED");
		expect(errorOf(result)).toContain('sendEvent("pong")');
		expect(errorOf(result)).toContain('"l" has ended: the other side closed it');
	});

	it("a wait step for a connection that closes fails at once", async () => {
		const { server, client } = await newPair();

		const result = await runAll(
			[server, client],
			testCase("the client leaves", (test) => {
				test.use(server).onConnection("l");
				test
					.use(server)
					.onMessage("ping")
					.delay(50)
					.mockEvent("pong", ({ n }) => ({ n }));
				test.use(client).connect();
				test.use(client).sendMessage("ping", { n: 1 });
				test.use(client).disconnect();
				test.use(server).waitMessage("ask", { linkId: "l" }).timeout(5000);
			})
		);

		expect(result.testCases[0].failure?.code).toBe("ERR_CONNECTION_CLOSED");
		expect(result.duration).toBeLessThan(2000);
	});
});

describe("order of the steps", () => {
	it("T-USE-62: a wait before the step that causes it names that step", async () => {
		const { server, client } = await newPair();

		const result = await runAll(
			[server, client],
			testCase("message", (test) => {
				test.use(server).waitMessage("ping").timeout(50);
				test.use(client).connect();
				test.use(client).sendMessage("ping", { n: 1 });
			}),
			testCase("event", (test) => {
				test
					.use(server)
					.onMessage("ping")
					.mockEvent("pong", ({ n }) => ({ n }));
				test.use(client).connect();
				test.use(client).waitEvent("pong").timeout(50);
				test.use(client).sendMessage("ping", { n: 1 });
			})
		);

		expect(result.testCases.map(({ failure }) => failure?.code)).toEqual(["ERR_WAIT_TIMEOUT", "ERR_WAIT_TIMEOUT"]);
		expect(errorOf(result, "message")).toContain('move waitMessage("ping") behind step 3 sendMessage("ping")');
		expect(errorOf(result, "event")).toContain('move waitEvent("pong") behind step 4 sendMessage("ping")');
	});

	it.each([
		false,
		true,
	])("T-USE-62: waitConnection() with strictOrder after the connection, autoConnect: %s", async (autoConnect) => {
		const address = await newAddress();
		const server = newServer("srv", address);
		const client = newClient("cli", address, { autoConnect });

		const result = await runAll(
			[server, client],
			testCase("too late", (test) => {
				if (!autoConnect) test.use(client).connect();
				pause(test, 50);
				test.use(server).waitConnection("l", { strictOrder: true }).timeout(100);
			})
		);

		expect(result.testCases[0].failure?.code).toBe("ERR_STRICT_ORDER");
		expect(errorOf(result)).toContain("Strict ordering violation");
		expect(errorOf(result)).toContain(
			autoConnect ? "Fix: a connection was open before the test case." : "Fix: remove strictOrder"
		);
	});

	it("T-USE-66: a second wait for one message names the step that took it", async () => {
		const { server, client } = await newPair();

		const result = await runAll(
			[server, client],
			testCase("waits twice", (test) => {
				test.use(client).connect();
				test.use(client).sendMessage("ping", { n: 1 });
				test.use(server).waitMessage("ping", any).timeout(1000);
				test.use(server).waitMessage("ping", any).timeout(50);
			}),
			testCase("mock and wait", (test) => {
				test
					.use(server)
					.onMessage("ping")
					.mockEvent("pong", ({ n }) => ({ n }));
				test.use(client).connect();
				test.use(client).sendMessage("ping", { n: 1 });
				test.use(server).waitMessage("ping", any).timeout(1000);
				test.use(client).waitEvent("pong", any).timeout(1000);
			})
		);

		expect(result.testCases[0].failure).toMatchObject({ code: "ERR_WAIT_TIMEOUT", step: 4 });
		expect(errorOf(result)).toContain('step 3 waitMessage("ping") took it');
		expect(result.testCases[1].passed, errorOf(result, "mock and wait")).toBe(true);
	});
});

describe("connection of a client", () => {
	it.each([
		"sendMessage",
		"waitEvent",
	] as const)("T-USE-63: %s() without a connection fails at once", async (method) => {
		const { server, client } = await newPair();
		const step = (test: TestCaseBuilder) =>
			method === "sendMessage" ? test.use(client).sendMessage("ping", { n: 1 }) : test.use(client).waitEvent("pong");

		const result = await runAll(
			[server, client],
			testCase("before connect()", (test) => {
				step(test);
				test.use(client).connect();
			}),
			testCase("after disconnect()", (test) => {
				test.use(client).connect();
				test.use(client).disconnect();
				step(test);
			}),
			testCase("after the server closed", (test) => {
				test.use(server).onConnection("l");
				test.use(client).connect();
				test.use(server).disconnect("l");
				test.use(client).waitDisconnect(any).timeout(1000);
				step(test);
			})
		);

		const codes = result.testCases.map(({ failure }) => failure?.code);
		expect(codes).toEqual(["ERR_NOT_CONNECTED", "ERR_NOT_CONNECTED", "ERR_NOT_CONNECTED"]);
		expect(errorOf(result, "after disconnect()")).toContain("the test has closed it");
		expect(errorOf(result, "after the server closed")).toContain("the other side closed it");
		expect(result.duration).toBeLessThan(2000);
	});

	it("T-USE-63: disconnect() without a connection does nothing", async () => {
		const { server, client } = await newPair();

		const result = await runAll(
			[server, client],
			testCase("cleans up", (test) => {
				test.use(client).disconnect();
				test.use(client).connect();
				test.use(client).disconnect();
			}).after((test) => test.use(client).disconnect())
		);

		expect(result.passed, errorOf(result)).toBe(true);
	});

	it.each([true, false])("T-USE-64: a second connect() is refused, autoConnect: %s", async (autoConnect) => {
		const address = await newAddress();
		const server = newServer("srv", address);
		const client = newClient("cli", address, { autoConnect });

		const result = await runAll(
			[server, client],
			testCase("connects again", (test) => {
				if (!autoConnect) test.use(client).connect();
				test.use(client).connect();
			}).after((test) => {
				// The first connection is still open
				test.use(client).sendMessage("ping", { n: 1 });
				test.use(server).waitMessage("ping", any).timeout(1000);
			})
		);

		const holder = autoConnect ? "by autoConnect" : 'by test case "connects again"';
		expect(result.testCases[0].failure?.code).toBe("ERR_ALREADY_CONNECTED");
		expect(errorOf(result)).toContain(`AsyncClient "cli" is already connected ${holder}`);
		expect(result.testCases[0].steps.slice(-2).map(({ passed }) => passed)).toEqual([true, true]);
	});

	it("T-USE-64: parallel test cases cannot both connect one client", async () => {
		const { server, client } = await newPair();
		const connecting = (name: string, wait: number) =>
			testCase(name, (test) => {
				pause(test, wait);
				test.use(client).connect();
				pause(test, 50);
				test.use(client).sendMessage("ping", { n: 1 });
			});

		const result = await runParallel([server, client], connecting("first", 1), connecting("second", 30));

		expect(errorOf(result, "first")).toBe("");
		expect(errorOf(result, "second")).toContain('already connected by test case "first"');
	});
});

describe("answers without an end", () => {
	it("T-USE-77: a step in a handler comes too late", async () => {
		const { server, client } = await newPair();

		const result = await runAll(
			[server, client],
			testCase("sends again", (test) => {
				const api = test.use(client);
				test
					.use(server)
					.onMessage("ping")
					.mockEvent("pong", ({ n }) => ({ n }));
				api.onEvent("pong").assert(() => api.sendMessage("ping", { n: 2 }));
				api.connect();
				api.sendMessage("ping", { n: 1 });
				api.waitEvent("pong", any).timeout(1000);
			})
		);

		expect(result.passed).toBe(false);
		expect(errorOf(result)).toContain(
			'sendMessage("ping") was called while test case "sends again" was already running'
		);
	});

	it("T-USE-77: two sides that answer each other end with the test case", async () => {
		const { address, server, client } = await newPair();
		const program = new DataSource("program", { adapter: createFakeAdapter() });
		const connection = createDeferred<IAsyncClientAdapter>();
		let answers = 0;

		const run = scenario({ name: "loop", components: [server, client, program], timeout: 300 });
		const result = await run.run(
			testCase("never ends", (test) => {
				test
					.use(server)
					.onMessage("ping")
					.mockEvent("pong", ({ n }) => ({ n: n + 1 }));
				test.use(program).exec("answer every event", async () => {
					const adapter = await newProtocol().createClient({ targetAddress: address });
					connection.resolve(adapter);
					adapter.onMessage(({ payload }) => {
						answers++;
						adapter.send({ type: "ping", payload }).catch(() => {});
					});
					await adapter.send({ type: "ping", payload: { n: 1 } });
				});
				test.use(client).connect();
				test.use(client).waitEvent("news").timeout(10_000);
			})
		);
		await (await connection.promise).close();

		expect(result.testCases[0].failure?.code).toBe("ERR_TEST_TIMEOUT");
		expect(answers).toBeGreaterThan(1);
		expect(result.duration).toBeLessThan(3000);
		expectCleanEnd(server, client, program);
	});
});

describe("targetAddress as a function", () => {
	type Target = NonNullable<AsyncServerOptions<AsyncTestProtocol>["targetAddress"]>;
	const cases: Array<[string, (own: { host: string; port: number }) => unknown, string, string]> = [
		["its own address", (own) => ({ ...own, host: "localhost" }), "ERR_PROXY_LOOP", "proxy (127.0.0.1:"],
		["undefined", () => undefined, "ERR_INVALID_OPTION", "received undefined"],
		["a rejection", () => Promise.reject(new Error("no route today")), "ERR_UPSTREAM", "no route today"],
		["{ host: 5 }", () => ({ host: 5 }), "ERR_INVALID_OPTION", "targetAddress().host"],
		["nothing at all", () => new Promise(() => {}), "ERR_UPSTREAM", "no address within 100 ms"],
	];

	it.each(cases)("T-USE-83: %s ends the client and names the reason", async (_, choose, code, text) => {
		const address = await newAddress();
		const protocol = new MemoryProtocol({ timeout: 100 });
		const targetAddress = (() => choose(address)) as Target;
		const proxy = newServer("proxy", address, { protocol, targetAddress });
		const client = newClient("cli", address, { protocol });

		const result = await runAll(
			[proxy, client],
			testCase("connects", (test) => {
				test.use(proxy);
				test.use(client).connect();
				test.use(client).waitDisconnect(any).timeout(1000);
			})
		);

		expect(result.testCases[0].steps.map(({ passed }) => passed)).toEqual([true, true]);
		expect(result.testCases[0].failure?.code).toBe(code);
		expect(errorOf(result)).toContain(text);
	});
});
