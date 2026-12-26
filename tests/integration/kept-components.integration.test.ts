/**
 * Components with a lifetime of "file" or "run", over several scenarios.
 */

import {
	Client,
	DataSource,
	HttpProtocol,
	type Lifetime,
	Server,
	scenario,
	stopKept,
	type TestResult,
	TesturioError,
	testCase,
} from "testurio";
import type { Component } from "testurio/internal";
import { afterEach, describe, expect, it } from "vitest";
import { newAddress, newClient, newServer } from "../helpers/async-pairs";
import { errorOf } from "../helpers/clean-end";
import { call, startBackend } from "../helpers/http-peers";
import { followHttp, followSocket, watchLife } from "../helpers/outside-client";
import { Probe, type ProbeOptions } from "../helpers/probe-component";
import { act, warningsOf } from "../helpers/run-case";
import { runScript } from "../helpers/run-script";
import { openSocket, startWsServer } from "../helpers/ws-peers";
import { createFakeAdapter } from "../mocks/fakeDSAdapter";

interface Api {
	getOrder: { request: { method: "GET"; path: "/order" }; response: { code: 200; body: { a: number } } };
	getPrice: { request: { method: "GET"; path: "/price" }; response: { code: 200; body: { a: number } } };
}

const ORDER = { method: "GET", path: "/order" } as const;
const PRICE = { method: "GET", path: "/price" } as const;
const HOST = "127.0.0.1";
const never = () => new Promise<never>(() => {});

afterEach(async () => {
	expect(await stopKept()).toEqual([]);
});

/** A backend that is no component, a proxy in front of it and a client of the test */
async function newHttpProxy(lifetime: Lifetime = "run") {
	const { port, seen } = await startBackend();
	const listenAddress = await newAddress();
	const proxy = new Server("proxy", {
		protocol: new HttpProtocol<Api>(),
		listenAddress,
		targetAddress: { host: HOST, port },
		lifetime,
	});
	const api = new Client("api", { protocol: new HttpProtocol<Api>(), targetAddress: listenAddress });
	return { proxy, api, seen, port: listenAddress.port };
}

/** The client gets `a` from the proxy; the backend answers 1 */
function getOrder(
	name: string,
	{ proxy, api }: { proxy: Server<HttpProtocol<Api>>; api: Client<HttpProtocol<Api>> },
	a = 1,
	mock?: number
) {
	return testCase(name, (test) => {
		if (mock !== undefined) {
			test
				.use(proxy)
				.onRequest("getOrder", ORDER)
				.mockResponse(() => ({ code: 200, body: { a: mock } }));
		}
		test.use(api).request("getOrder", ORDER);
		test
			.use(api)
			.onResponse("getOrder")
			.assert(`a is ${a}`, ({ body }) => Object(body).a === a);
	});
}

function expectPassed(...results: TestResult[]): void {
	for (const { passed, testCases, error } of results) {
		expect(passed, [error, ...testCases.map((testCase) => testCase.error)].join("\n")).toBe(true);
	}
}

function newProbe(name: string, options: ProbeOptions = {}) {
	return new Probe(name, { lifetime: "run", ...options });
}

const probeCase = (...probes: Probe[]) =>
	testCase("runs", (test) => {
		for (const probe of probes) test.use(probe).run("works");
	});

type WsSocket = Parameters<Parameters<typeof startWsServer>[0]>[0];

describe("lifetime", () => {
	it('T-85: proxies with "run" start once, clients outside of the tests notice nothing of the scenarios', async () => {
		const http = await newHttpProxy();
		const wsPort = await startWsServer((socket) => {
			socket.on("message", () => socket.send(JSON.stringify({ type: "pong", payload: { n: 0 } })));
		});
		const wsAddress = await newAddress();
		const wsProxy = newServer("ws proxy", wsAddress, { targetAddress: { host: HOST, port: wsPort }, lifetime: "run" });
		const feed = newClient("feed", wsAddress, { autoConnect: true });
		const mockAddress = await newAddress();
		const prices = new Server("prices", { protocol: new HttpProtocol<Api>(), listenAddress: mockAddress });
		const priceApi = new Client("price api", { protocol: new HttpProtocol<Api>(), targetAddress: mockAddress });
		const db = new DataSource("db", { adapter: createFakeAdapter() });
		const kept = [http.proxy, wsProxy].map(watchLife);
		const others = [http.api, feed, prices, priceApi, db].map(watchLife);
		const components = [http.proxy, wsProxy, http.api, feed, prices, priceApi, db];

		const run = (n: number) =>
			scenario({ name: `scenario ${n}`, components }).run([
				getOrder("mocked by the proxy", http, 1),
				testCase("all together", (test) => {
					test.use(priceApi).request("getPrice", PRICE);
					test
						.use(prices)
						.onRequest("getPrice", PRICE)
						.mockResponse(() => ({ code: 200, body: { a: n } }));
					test
						.use(priceApi)
						.onResponse("getPrice")
						.assert(({ body }) => body.a === n);
					test.use(feed).sendMessage("ping", { n });
					test.use(feed).waitEvent("pong");
					test.use(db).exec("reads", async (client) => client.get("x"));
					act(test, () => Promise.all(outside.map(({ answers }) => answers())));
				}),
			]);
		// The first scenario starts the proxies
		expectPassed(await scenario({ name: "start", components: [http.proxy, wsProxy] }).run(testCase("empty", () => {})));
		const outside = [followHttp(http.port, "/status"), await followSocket(wsAddress.port)];

		for (const n of [1, 2, 3]) {
			expectPassed(await run(n));
			for (const client of outside) await client.answers();
		}

		for (const client of outside) {
			expect(client.failures).toEqual([]);
			expect(client.count()).toBeGreaterThan(9);
			await client.end();
		}
		expect(kept).toEqual(kept.map(() => ({ starts: 1, stops: 0 })));
		expect(others).toEqual(others.map(() => ({ starts: 3, stops: 3 })));
		expect(await stopKept()).toEqual([]);
		expect(kept).toEqual(kept.map(() => ({ starts: 1, stops: 1 })));
		await expect(call({ port: http.port, path: "/status" })).rejects.toThrow("ECONNREFUSED");
	});

	it.each([undefined, "scenario"] as const)("T-85: %s is a restart with each scenario", async (lifetime) => {
		const probe = new Probe("probe", { lifetime });
		for (let i = 0; i < 2; i++) expectPassed(await scenario({ name: "S", components: [probe] }).run(probeCase(probe)));
		const once = ["probe started", "works", "probe stopped"];
		expect(probe.log).toEqual([...once, ...once]);
		expect(await stopKept()).toEqual([]);
	});
});

describe("stopKept()", () => {
	it("T-86: stops the components of a lifetime once, users before what they use", async () => {
		const log: string[] = [];
		const db = newProbe("db", { log, role: "resource" });
		const server = newProbe("server", { log, lifetime: "file" });
		const client = newProbe("client", { log, role: "client" });
		const other = newProbe("other", { log, role: "client", lifetime: "file" });
		const components = [client, other, server, db];
		expect(await stopKept()).toEqual([]);

		expectPassed(await scenario({ name: "S", components }).run(testCase("empty", (test) => test.use(db).run("works"))));
		expect(log.splice(0).filter((entry) => entry.endsWith("stopped"))).toEqual([]);
		expect(await stopKept("file")).toEqual([]);
		expect(log.splice(0)).toEqual(["other stopped", "server stopped"]);
		expect(await stopKept("file")).toEqual([]);

		expectPassed(await scenario({ name: "S", components }).run(probeCase(server)));
		expect(log.splice(0)).toEqual(["server started", "other started", "works"]);
		// Two calls at the same time wait for the same stop
		expect(await Promise.all([stopKept("run"), stopKept()])).toEqual([[], []]);
		expect(log.splice(0)).toHaveLength(4);
		expect(components.map((component) => component.isStopped())).toEqual([true, true, true, true]);
		expect(await stopKept()).toEqual([]);
		expect(log).toEqual([]);
	});

	it("T-86: returns the errors, and waits no longer than the stopTimeout of the scenario", async () => {
		const failing = newProbe("failing", {
			onStop: () => {
				throw new Error("disk full");
			},
		});
		const endless = newProbe("endless", { onStop: never });
		const good = newProbe("good", { role: "resource" });
		const components = [failing, endless, good];
		const result = await scenario({ name: "S", components, stopTimeout: 200 }).run(probeCase(good));
		expectPassed(result);

		const errors = await stopKept();

		expect(errors.map(({ message }) => message).sort()).toEqual([
			'Probe "endless" did not stop cleanly: no answer within 200 ms.',
			'Probe "failing" did not stop cleanly: disk full.',
		]);
		expect(errors.every((error) => error instanceof TesturioError && error.code === "ERR_COMPONENT_STOP")).toBe(true);
		expect(good.log).toContain("good stopped");
		expect(await stopKept()).toEqual([]);
	});

	it("T-86: refuses another lifetime", async () => {
		const wrong: unknown = "files";
		await expect(Reflect.apply(stopKept, undefined, [wrong])).rejects.toMatchObject({ code: "ERR_INVALID_ARGUMENT" });
	});

	it("T-86: works in a script, whose process ends after it", async () => {
		const { stdout } = await runScript("kept-components", []);
		const { runs, errors } = JSON.parse(stdout);
		expect(runs.map((run: { passed: boolean }) => run.passed)).toEqual([true, true]);
		expect(runs[0].port).toBe(runs[1].port);
		expect(errors).toBe(0);
	});
});

describe("the next scenario", () => {
	it("T-87: gets plain forwarding: no hook of a test case and no rule of init() is left", async () => {
		const http = await newHttpProxy();
		const components = [http.proxy, http.api];
		const first = scenario({ name: "first", components }).init((test) =>
			test
				.use(http.proxy)
				.onRequest("getPrice", PRICE)
				.mockResponse(() => ({ code: 200, body: { a: 7 } }))
		);
		const price = () => call({ port: http.port, path: "/price" });
		let during = "";
		expectPassed(
			await first.run([
				getOrder("mocked", http, 5, 5),
				testCase("rule of init()", (test) => act(test, async () => (during = String((await price()).body)))),
			])
		);
		expect(during).toBe('{"a":7}');
		expect(String((await price()).body)).toBe('{"a":1}');
		expect(http.proxy.getAllHooks()).toEqual([]);

		const second = await scenario({ name: "second", components, failOnWarnings: true }).run(getOrder("plain", http, 1));
		expectPassed(second);
	});

	it("T-87: gets no error and no message of the time before it", async () => {
		const sockets: WsSocket[] = [];
		const backendPort = await startWsServer((socket) => {
			sockets.push(socket);
			socket.on("message", () => socket.send(JSON.stringify({ type: "news", payload: { n: 9 } })));
		});
		const address = await newAddress();
		const server = newServer("srv", address, { lifetime: "run" });
		const feed = newClient("feed", { host: HOST, port: backendPort }, { autoConnect: true, lifetime: "run" });
		const user = newClient("user", address, { autoConnect: true });
		const components = [server, feed, user];
		const failing = await scenario({ name: "first", components }).run(
			testCase("fails", (test) => {
				test.use(user).sendMessage("ping", { n: 1 });
				test
					.use(server)
					.onMessage("ping")
					.assert("never true", () => false);
				test.use(user).sendMessage("ask", { n: 1 });
				test
					.use(server)
					.onMessage("ask")
					.mockEvent("pong", ({ n }) => ({ n }));
				test.use(user).waitEvent("pong");
			})
		);
		expect(errorOf(failing)).toContain("never true");

		// Between the scenarios. The answer to a ping tells that the message before it was read.
		const outside = await openSocket(address.port);
		outside.send(JSON.stringify({ type: "ping", payload: { n: 2 } }));
		sockets[0].send(JSON.stringify({ type: "news", payload: { n: 3 } }));
		for (const socket of [outside, sockets[0]]) {
			const pong = new Promise((resolve) => socket.once("pong", resolve));
			socket.ping();
			await pong;
		}

		const news: number[] = [];
		const second = await scenario({ name: "second", components, failOnWarnings: true }).run(
			testCase("clean", (test) => {
				test
					.use(feed)
					.onEvent("news")
					.assert(({ n }) => news.push(n) > 0);
				test.use(feed).sendMessage("ask", { n: 9 });
				test.use(feed).waitEvent("news");
				test.use(user).sendMessage("ask", { n: 1 });
				test
					.use(server)
					.onMessage("ask")
					.mockEvent("pong", ({ n }) => ({ n }));
				test.use(user).waitEvent("pong");
			})
		);
		expectPassed(second);
		expect(news).toEqual([9]);
		expect(sockets).toHaveLength(1);
	});

	it("T-87: forgets the errors of a scenario", async () => {
		const probe = newProbe("probe");
		const reports = testCase("reports", (test) => test.use(probe).run("report", () => probe.report(new Error("old"))));
		expect(errorOf(await scenario({ name: "first", components: [probe] }).run(reports))).toContain("old");
		expect(probe.isStarted()).toBe(true);
		expect(probe.getUnhandledErrors()).toEqual([]);
	});

	it("T-87: does not hear of a handler of init() that fails after the end of its scenario", async () => {
		const probe = newProbe("probe");
		const late = Promise.withResolvers<void>();
		const first = scenario({ name: "first", components: [probe], stopTimeout: 1 }).init((test) =>
			test.use(probe).on("message", () => late.promise)
		);
		let work: Promise<unknown> = Promise.resolve();
		const session = first.session();
		await session.start();
		work = probe.receive("message");
		await session.stop();

		const second = scenario({ name: "second", components: [probe] }).session();
		await second.start();
		const result = await second.runTestCase(
			testCase("clean", (test) =>
				test.use(probe).run("the old handler fails", async () => {
					late.reject(new Error("too late"));
					await work;
				})
			)
		);
		expect(result.error).toBeUndefined();
		expectPassed(await second.stop());
	});
});

describe("a kept component that does not run", () => {
	it("T-88: is started again after a stop from outside and after a crash", async () => {
		let starts = 0;
		const probe = newProbe("probe", {
			onStart: () => {
				if (++starts === 3) throw new Error("crashed");
			},
		});
		const run = () => scenario({ name: "S", components: [probe] }).run(probeCase(probe));
		expectPassed(await run());
		await probe.stop();
		expectPassed(await run());
		await probe.stop();
		await expect(probe.start()).rejects.toThrow("crashed");
		expect(probe.getState()).toBe("error");
		expectPassed(await run());
		expect(starts).toBe(4);
	});

	it("T-88: fails each scenario whose start fails, and starts when it can", async () => {
		const http = await newHttpProxy();
		const { server: blocker } = await startBackend(undefined, { port: http.port });
		const run = () => scenario({ name: "S", components: [http.proxy, http.api] }).run(getOrder("order", http));

		for (let i = 0; i < 2; i++) expect((await run()).error).toContain("EADDRINUSE");
		await new Promise((done) => blocker.close(done));
		expectPassed(await run(), await run());
	});

	it("T-88: a second object on its port gets the hint to define it once", async () => {
		const [first, second] = [await newHttpProxy(), await newHttpProxy()];
		const twin = new Server("proxy", {
			protocol: new HttpProtocol<Api>(),
			listenAddress: { host: HOST, port: first.port },
			targetAddress: { host: HOST, port: second.port },
			lifetime: "run",
		});
		expectPassed(await scenario({ name: "a", components: [first.proxy, first.api] }).run(getOrder("order", first)));

		const result = await scenario({ name: "b", components: [twin] }).run(testCase("empty", () => {}));

		expect(result.error).toContain(
			'Server "proxy" with lifetime "run" still listens there. Define it once, in a file that all test files import.'
		);
		expect(first.proxy.isStarted()).toBe(true);
	});
});

describe("sharing a kept component", () => {
	it("T-89: two scenarios at the same time get ERR_COMPONENT_IN_USE, and the first one keeps its hooks", async () => {
		const http = await newHttpProxy();
		const [entered, leave] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
		const first = scenario({ name: "P", components: [http.proxy] }).run(
			testCase("holds it", (test) => {
				test
					.use(http.proxy)
					.onRequest("getOrder", ORDER)
					.mockResponse(() => ({ code: 200, body: { a: 3 } }));
				act(test, async () => {
					entered.resolve();
					await leave.promise;
					expect(String((await call({ port: http.port, path: "/order" })).body)).toBe('{"a":3}');
				});
			})
		);
		await entered.promise;
		const second = await scenario({ name: "Q", components: [http.proxy] }).run(testCase("too early", () => {}));
		leave.resolve();

		expect(second.testCases[0].failure?.code).toBe("ERR_COMPONENT_IN_USE");
		expect(second.error).toContain('is in use by scenario "P"');
		expectPassed(await first);
	});

	it("T-89: parallel test cases share it, and one taken with use() stays after its test case", async () => {
		const probe = newProbe("probe");
		const empty = scenario({ name: "S" });
		expectPassed(await empty.run(probeCase(probe), probeCase(probe)));
		expectPassed(await empty.run([probeCase(probe), probeCase(probe)]));
		expect(probe.log.filter((entry) => entry !== "works")).toEqual(["probe started"]);
		expect(probe.isStarted()).toBe(true);
	});
});

describe("checkKept of a session", () => {
	it('T-86: is asked before a component with "run" starts, and its error keeps it from starting', async () => {
		const asked: string[] = [];
		const run = newProbe("run");
		const file = newProbe("file", { lifetime: "file" });
		const other = new Probe("scenario");
		const refuse = (component: Component) => {
			asked.push(component.name);
			return new TesturioError("not here", { code: "ERR_KEPT_ISOLATED" });
		};
		const users = scenario({ name: "S", components: [run, file, other] });
		const refused = users.session({ checkKept: refuse });
		expect((await refused.start())?.message).toContain("not here");
		await refused.stop();
		expect(asked).toEqual(["run"]);
		expect(run.log).toEqual([]);

		expectPassed(await users.run(probeCase(run)));
		const again = users.session({ checkKept: refuse });
		expect(await again.start()).toBeUndefined();
		expectPassed(await again.stop());
		expect(asked).toEqual(["run"]);
	});

	it("T-86: a start that goes on after a cancel leaves no hook behind", async () => {
		const [begun, open] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
		const probe = newProbe("slow", {
			onStart: () => {
				begun.resolve();
				return open.promise;
			},
		});
		const session = scenario({ name: "S", components: [probe], stopTimeout: 20 })
			.init((test) => test.use(probe).on("message"))
			.session();
		const start = session.start();
		await begun.promise;
		session.cancel();
		expect((await start)?.message).toContain("after the cancel");
		await session.stop();
		open.resolve();

		const next = await scenario({ name: "next", components: [probe] }).run(probeCase(probe));
		expectPassed(next);
		expect(warningsOf(next.testCases[0])).toEqual([]);
		expect(probe.getAllHooks()).toEqual([]);
		expect(probe.log).toEqual(["slow started", "works"]);
	});
});
