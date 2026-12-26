/**
 * AsyncClients that keep their connection, and clients whose target restarts.
 */

import {
	type Address,
	type AsyncClient,
	Client,
	HttpProtocol,
	Server,
	scenario,
	stopKept,
	type TestCase,
	type TestCaseBuilder,
	type TestResult,
	testCase,
} from "testurio";
import type { Component } from "testurio/internal";
import { afterEach, describe, expect, it } from "vitest";
import {
	type AsyncTestProtocol,
	newAddress,
	newClient,
	newProtocol,
	newServer,
	PROTOCOLS,
	type ProtocolName,
} from "../helpers/async-pairs";
import { errorOf } from "../helpers/clean-end";
import { ANY_PORT } from "../helpers/grpc-peers";
import { call, startBackend } from "../helpers/http-peers";
import { watchLife } from "../helpers/outside-client";
import { act, warningsOf } from "../helpers/run-case";
import { startWsServer } from "../helpers/ws-peers";

type Feed = AsyncClient<AsyncTestProtocol>;
type WsSocket = Parameters<Parameters<typeof startWsServer>[0]>[0];
const HOST = "127.0.0.1";

afterEach(async () => {
	expect(await stopKept()).toEqual([]);
});

/** A service where a connection has to log in with "ask"; "ping" is answered with 1 after that and with 0 before */
async function startService() {
	const sockets: WsSocket[] = [];
	const port = await startWsServer((socket) => {
		let isLoggedIn = false;
		sockets.push(socket);
		socket.on("message", (data) => {
			const { type } = JSON.parse(String(data));
			if (type === "ask") isLoggedIn = true;
			socket.send(JSON.stringify({ type: type === "ask" ? "news" : "pong", payload: { n: Number(isLoggedIn) } }));
		});
	});
	return { address: { host: HOST, port }, sockets };
}

const login = (feed: Feed) => (test: TestCaseBuilder) => {
	test.use(feed).sendMessage("ask", { n: 1 });
	test.use(feed).waitEvent("news");
};

/** @param n - 1 when the connection is logged in, 0 when it is not */
const check = (feed: Feed, n: number, name = "check"): TestCase =>
	testCase(name, (test) => {
		test.use(feed).sendMessage("ping", { n: 0 });
		test
			.use(feed)
			.waitEvent("pong")
			.assert(`login: ${n}`, (event) => event.n === n);
	});

const run = (components: Component[], testCases: TestCase[], failOnWarnings = false): Promise<TestResult> =>
	scenario({ name: "S", components, failOnWarnings }).run(testCases);

/** Waits until a client has noticed the end of its connection */
async function untilLost(feed: Feed): Promise<void> {
	while (Reflect.get(feed, "_connection") !== undefined) await new Promise((done) => setTimeout(done, 2));
}

function expectPassed(...results: TestResult[]): void {
	for (const { passed, testCases, error } of results) {
		expect(passed, [error, ...testCases.map((testCase) => testCase.error)].join("\n")).toBe(true);
	}
}

const warningsIn = ({ testCases }: TestResult) => testCases.map(warningsOf);

describe("the connection of an AsyncClient", () => {
	it("T-90: is a new one for each scenario by default", async () => {
		const { address, sockets } = await startService();
		const feed = newClient("feed", address, { autoConnect: true });
		expectPassed(await run([feed], [testCase("login", login(feed)), check(feed, 1)]));
		expectPassed(await run([feed], [check(feed, 0)]));
		expect(sockets).toHaveLength(2);
	});

	it("T-90: is kept with a lifetime, and the login with it", async () => {
		const { address, sockets } = await startService();
		const feed = newClient("feed", address, { autoConnect: true, lifetime: "file" });
		expectPassed(
			await run([feed], [testCase("login", login(feed)), check(feed, 1)], true),
			await run([feed], [check(feed, 1)], true),
			await scenario({ name: "in the test case" }).run(check(feed, 1))
		);
		expect(sockets).toHaveLength(1);
		const closed = new Promise((resolve) => sockets[0].once("close", resolve));
		expect(await stopKept("file")).toEqual([]);
		await closed;
	});

	it.each([
		[
			"closes it",
			(socket: WsSocket) => socket.close(1001, "restart"),
			/had ended \((1001 restart|the other side closed it)\)/,
		],
		["breaks it", (socket: WsSocket) => socket.terminate(), /had ended \(the connection broke/],
	])("T-90: lost between two scenarios: the service %s, the next one has a new one and one warning", async (_, end, text) => {
		const { address, sockets } = await startService();
		const feed = newClient("feed", address, { autoConnect: true, lifetime: "run" });
		expectPassed(await run([feed], [testCase("login", login(feed))]));

		end(sockets[0]);
		await untilLost(feed);
		const second = await run([feed], [check(feed, 0, "first"), check(feed, 0, "second")]);

		expectPassed(second);
		expect(warningsIn(second)).toEqual([["WARN_KEPT_RECONNECTED"], []]);
		expect(second.testCases[0].warnings[0].message).toMatch(text);
		expect(second.testCases[0].warnings[0].message).toContain("login, subscriptions");

		end(sockets[1]);
		await untilLost(feed);
		const strict = await run([feed], [check(feed, 0)], true);
		expect(strict.testCases[0].failure?.code).toBe("WARN_KEPT_RECONNECTED");
		expect(sockets).toHaveLength(3);
	});

	it("T-90: lost between two scenarios: init() of the next one has the new one", async () => {
		const { address, sockets } = await startService();
		const feed = newClient("feed", address, { autoConnect: true, lifetime: "run" });
		expectPassed(await run([feed], [check(feed, 0)]));
		sockets[0].terminate();
		await untilLost(feed);

		const next = scenario({ name: "S", components: [feed] }).init((test) =>
			test.use(feed).sendMessage("ask", { n: 1 })
		);
		const result = await next.run([check(feed, 1, "first"), check(feed, 1, "second")]);

		expectPassed(result);
		expect(warningsIn(result).map((codes) => codes.filter((code) => code === "WARN_KEPT_RECONNECTED").length)).toEqual([
			1, 0,
		]);
	});

	it("T-90: lost right before the next scenario, so that nobody has read the end yet", async () => {
		const { address, sockets } = await startService();
		const feed = newClient("feed", address, { autoConnect: true, lifetime: "run" });
		expectPassed(await run([feed], [check(feed, 0)]));
		for (let n = 0; n < 10; n++) {
			sockets[n].terminate();
			const next = await run([feed], [check(feed, 0)]);
			expectPassed(next);
			expect(warningsIn(next)).toEqual([["WARN_KEPT_RECONNECTED"]]);
		}
	});

	it("T-90: lost, then used by two test cases at the same time: one connection, one warning", async () => {
		const { address, sockets } = await startService();
		const feed = newClient("feed", address, { autoConnect: true, lifetime: "run" });
		const session = scenario({ name: "S", components: [feed] }).session();
		await session.start();
		sockets[0].terminate();
		await untilLost(feed);
		const results = await Promise.all(["a", "b"].map((name) => session.runTestCase(check(feed, 0, name))));
		expect(results.map(({ error }) => error)).toEqual([undefined, undefined]);
		expect(results.flatMap(warningsOf)).toEqual(["WARN_KEPT_RECONNECTED"]);
		expect(sockets).toHaveLength(2);
		await session.stop();
	});

	it("T-90: lost before its client has noticed that", async () => {
		const { address, sockets } = await startService();
		const feed = newClient("feed", address, { autoConnect: true, lifetime: "run" });
		expectPassed(await run([feed], [check(feed, 0)]));
		// Closed, but the handler for the end has not been called
		const { adapter } = Reflect.get(feed, "_connection");
		Object.defineProperty(adapter, "isConnected", { value: false });

		const second = await run([feed], [check(feed, 0)]);

		expectPassed(second);
		expect(warningsIn(second)).toEqual([["WARN_KEPT_RECONNECTED"]]);
		expect(sockets).toHaveLength(2);
	});

	it("T-90: lost during a test case: that one fails, the next one connects again", async () => {
		const { address, sockets } = await startService();
		const feed = newClient("feed", address, { autoConnect: true, lifetime: "run" });
		const breaks = testCase("breaks", (test) => {
			test.use(feed).sendMessage("ping", { n: 0 });
			act(test, () => {
				sockets[0].terminate();
				return untilLost(feed);
			});
		});
		const result = await run([feed], [breaks, check(feed, 0)]);
		expect(result.testCases.map(({ passed }) => passed)).toEqual([false, true]);
		expect(errorOf(result, "breaks")).toContain("the connection broke");
		expect(warningsIn(result)[1]).toEqual(["WARN_KEPT_RECONNECTED"]);
	});

	it("T-90: ended by the test, or as it expected: no warning", async () => {
		const { address, sockets } = await startService();
		const feed = newClient("feed", address, { autoConnect: true, lifetime: "run" });
		const disconnects = testCase("disconnects", (test) => test.use(feed).disconnect());
		expectPassed(await run([feed], [disconnects], true), await run([feed], [check(feed, 0)], true));
		const expects = testCase("expects the end", (test) => {
			test.use(feed).onDisconnect();
			act(test, () => {
				sockets[1].terminate();
				return untilLost(feed);
			});
		});
		expectPassed(await run([feed], [expects], true), await run([feed], [check(feed, 0)], true));
		expect(sockets).toHaveLength(3);
	});

	it("T-90: a service that is away fails the scenario, not the kept client", async () => {
		const address = await newAddress();
		const server = newServer("srv", address, { lifetime: "file" });
		const feed = newClient("feed", address, { autoConnect: true, lifetime: "file" });
		const life = watchLife(feed);
		const connected = testCase("connected", (test) => test.use(feed).sendMessage("ping", { n: 1 }));
		expectPassed(await run([server, feed], [connected]));
		await server.stop();
		await untilLost(feed);

		const away = await run([feed], [connected]);
		expect(away.testCases[0].failure?.code).toBe("ERR_CONNECT");
		const back = await run([server, feed], [connected]);
		expectPassed(back);
		expect(warningsIn(back)[0]).toContain("WARN_KEPT_RECONNECTED");
		expect(life).toEqual({ starts: 1, stops: 0 });
	});
});

describe("a kept client whose target restarts", () => {
	const empty = testCase("empty", () => {});

	it("T-91: gets ERR_KEPT_TARGET before anything starts", async () => {
		const [front, back] = [await newAddress(), await newAddress()];
		const feed = newClient("feed", front, { autoConnect: true, lifetime: "run" });
		const direct = newServer("srv", { ...front, host: "localhost" });
		const proxy = newServer("proxy", front, { targetAddress: back, lifetime: "run" });
		const backend = newServer("backend", back);
		const cases: Array<[Component[], string]> = [
			[[direct, feed], `AsyncServer "srv" (localhost:${front.port}), to which it connects, has lifetime "scenario"`],
			[[backend, proxy, feed], `AsyncServer "backend" (${HOST}:${back.port}), to which it connects, has lifetime`],
			[[newServer("srv", front, { lifetime: "file" }), feed], "The connection would end with each file."],
		];
		for (const [components, text] of cases) {
			const { testCases, error } = await run(components, [empty]);
			expect(testCases[0].failure?.code).toBe("ERR_KEPT_TARGET");
			expect(error).toContain(text);
			expect(components.map((component) => component.getState())).toEqual(components.map(() => "created"));
		}

		// Also for a server that a test case adds
		const addsServer = testCase("late", (test) => {
			test.use(feed);
			test.use(direct);
		});
		const late = await run([], [addsServer]);
		expect(late.testCases[0].failure?.code).toBe("ERR_KEPT_TARGET");

		const shorter = newClient("shorter", front, { autoConnect: true, lifetime: "file" });
		expectPassed(await run([newServer("srv", front, { lifetime: "run" }), shorter], [empty]));
	});

	it.each<[ProtocolName, string]>(
		PROTOCOLS.flatMap((name) => ["fixed", "function"].map((kind): [ProtocolName, string] => [name, kind]))
	)("T-91: %s, %s target: connects again with a warning", async (name, kind) => {
		const address = await newAddress();
		const isFixed = kind === "fixed";
		const server = newServer("srv", address, { protocol: newProtocol(name), ...(isFixed && { lifetime: "run" }) });
		const target = isFixed ? address : () => address;
		const feed = newClient("feed", address, {
			protocol: newProtocol(name),
			targetAddress: target,
			autoConnect: true,
			lifetime: "run",
		});
		const answered = testCase("answered", (test) => {
			test.use(feed).sendMessage("ping", { n: 1 });
			test
				.use(server)
				.onMessage("ping")
				.mockEvent("pong", ({ n }) => ({ n }));
			test.use(feed).waitEvent("pong");
		});
		const first = await run([server, feed], [answered]);
		if (isFixed) await server.stop();
		await untilLost(feed);
		const second = await run([server, feed], [answered]);

		expectPassed(first, second);
		expect([warningsIn(first), warningsIn(second)]).toEqual([[[]], [["WARN_KEPT_RECONNECTED"]]]);
	});

	it.each([
		"fixed",
		"function",
	])("T-91: HTTP client and proxy, %s target: every scenario gets its answers", async (kind) => {
		const listenAddress: Address = kind === "fixed" ? await newAddress() : ANY_PORT;
		const backend = new Server("backend", { protocol: new HttpProtocol(), listenAddress });
		const targetAddress = kind === "fixed" ? listenAddress : () => backend.address;
		const options = { protocol: new HttpProtocol(), lifetime: "run" } as const;
		const proxy = new Server("proxy", { ...options, listenAddress: ANY_PORT, targetAddress });
		const direct = new Client("direct", { ...options, targetAddress });
		const viaProxy = new Client("via proxy", { ...options, targetAddress: () => proxy.address });
		const lives = [proxy, direct, viaProxy].map(watchLife);

		for (const n of [1, 2, 3]) {
			const result = await run(
				[backend, proxy, direct, viaProxy],
				[
					testCase(`scenario ${n}`, (test) => {
						test
							.use(backend)
							.onRequest("get", { method: "GET", path: "/x" })
							.mockResponse(() => ({ code: 200, body: { n } }));
						for (const client of [direct, viaProxy]) {
							test.use(client).request("get", { method: "GET", path: "/x" });
							test
								.use(client)
								.onResponse("get")
								.assert(({ body }) => Object(body).n === n);
						}
					}),
				]
			);
			expectPassed(result);
		}
		expect(lives).toEqual(lives.map(() => ({ starts: 1, stops: 0 })));
	});

	it("T-91: a proxy whose target moves still answers requests that were sent on before", async () => {
		const [reached, answer] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
		const slow = await startBackend(async (_, res) => {
			reached.resolve();
			await answer.promise;
			res.end("old");
		});
		const quick = await startBackend((_, res) => res.end("new"));
		let port = slow.port;
		const proxy = new Server("proxy", {
			protocol: new HttpProtocol(),
			listenAddress: ANY_PORT,
			targetAddress: () => ({ host: HOST, port }),
			lifetime: "run",
		});
		expectPassed(await run([proxy], [empty]));
		const old = call({ port: proxy.address.port, path: "/" });
		await reached.promise;
		port = quick.port;
		expectPassed(await run([proxy], [empty]));

		expect(String((await call({ port: proxy.address.port, path: "/" })).body)).toBe("new");
		answer.resolve();
		expect(await old).toMatchObject({ status: 200, body: Buffer.from("old") });
	});
});
