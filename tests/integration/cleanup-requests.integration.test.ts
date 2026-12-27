/**
 * Requests in after() and stop() without a step that waits for their response: do they arrive?
 */

import { Client, HttpProtocol, Server, scenario, type TestCase, type TestCaseBuilder, testCase } from "testurio";
import { describe, expect, it } from "vitest";
import { type Backend, HOST, startBackend } from "../helpers/http-peers";
import { Probe } from "../helpers/probe-component";

interface Api {
	getUser: { request: { method: "GET"; path: "/users/7" }; response: { code: 200; body: { a: number } } };
	deleteUser: { request: { method: "DELETE"; path: "/users/7" }; response: { code: 200; body: { a: number } } };
}

const GET = { method: "GET", path: "/users/7" } as const;
const DELETE = { method: "DELETE", path: "/users/7" } as const;
const never = () => new Promise<never>(() => {});

/** Methods of the requests that arrived with their end */
const arrived = ({ seen }: Backend) => seen.map(({ method }) => method);

/** `hangs` gives no answer to requests with this method */
async function setUp({ hangs }: { hangs?: string } = {}) {
	const backend = await startBackend((req, res) => {
		if (req.method !== hangs) res.writeHead(200, { "content-type": "application/json" }).end('{"a":1}');
	});
	const targetAddress = { host: HOST, port: backend.port };
	const real = new Client("real", { protocol: new HttpProtocol<Api>(), targetAddress });
	const probe = new Probe("probe");
	const remove = (test: TestCaseBuilder) => test.use(real).request("deleteUser", DELETE);
	return { backend, real, probe, remove, components: [real, probe] };
}

type Session = ReturnType<ReturnType<typeof scenario>["session"]>;

/** Cancel the test case when its step waits */
async function cancelled(session: Session, probe: Probe, declare: (test: TestCaseBuilder) => void = () => {}) {
	let reach = () => {};
	const reached = new Promise<void>((resolve) => {
		reach = resolve;
	});
	const waiting = (after?: (test: TestCaseBuilder) => void): TestCase => {
		const waits = testCase("waits", (test) => {
			declare(test);
			test.use(probe).run("waits", () => {
				reach();
				return never();
			});
		});
		return after ? waits.after(after) : waits;
	};
	return async (after?: (test: TestCaseBuilder) => void) => {
		await session.start();
		const running = session.runTestCase(waiting(after));
		await reached;
		const start = performance.now();
		session.cancel(new Error("stopped by the user"));
		const result = await running;
		expect(result.error).toContain("stopped by the user");
		return { result, duration: performance.now() - start };
	};
}

describe("A request in after() that nobody waits for", () => {
	it("arrives when the test case is cancelled", async () => {
		const { backend, probe, remove, components } = await setUp();
		const session = scenario({ name: "Users", components }).session();
		const { result } = await (await cancelled(session, probe))(remove);

		expect(arrived(backend)).toEqual(["DELETE"]);
		expect(result.error).not.toContain("Errors");
		await session.stop();
	});

	it("arrives when the cancel comes while after() runs", async () => {
		const { backend, probe, remove, components } = await setUp();
		const session = scenario({ name: "Users", components }).session();
		await session.start();
		const passes = testCase("passes", (test) => test.use(probe).run("work")).after((test) => {
			test.use(probe).run("cancel", () => session.cancel());
			remove(test);
		});

		expect((await session.runTestCase(passes)).passed).toBe(true);
		expect(arrived(backend)).toEqual(["DELETE"]);
		await session.stop();
	});

	it("arrives when the time of the scenario is over", async () => {
		const { backend, probe, remove, components } = await setUp();
		const slow = testCase("too slow", (test) => test.use(probe).run("waits", never)).after(remove);
		const result = await scenario({ name: "Users", components, timeout: 300 }).run(slow);

		expect(result.testCases[0].failure?.code).toBe("ERR_TEST_TIMEOUT");
		expect(arrived(backend)).toEqual(["DELETE"]);
	});

	it("tells its error after a cancel", async () => {
		const { backend, probe, remove, components } = await setUp();
		const session = scenario({ name: "Users", components }).session();
		const run = await cancelled(session, probe);
		await new Promise((done) => backend.server.close(done));

		expect((await run(remove)).result.error).toMatch(/Errors outside of the steps:\n.*"deleteUser".*ECONNREFUSED/);
		await session.stop();
	});

	it.each([
		["its own limit", {}, 900, 3000],
		["the limit of a cancel", { stopTimeout: 200 }, 150, 900],
		["the limit of the scenario", { timeout: 200 }, 150, 900],
	])("ends within %s when no answer comes", async (_, limits, min, max) => {
		const { backend, probe, remove, components } = await setUp({ hangs: "DELETE" });
		const session = scenario({ name: "Users", components, ...limits }).session();
		const { duration } = await (await cancelled(session, probe))(remove);

		expect(arrived(backend)).toEqual(["DELETE"]);
		expect(duration).toBeGreaterThan(min);
		expect(duration).toBeLessThan(max);
		await session.stop();
	});
});

describe("A cancelled test case waits for nothing of its main part", () => {
	it.each([
		["with after()", true],
		["without after()", false],
	])("%s", async (_, hasCleanup) => {
		const { backend, real, probe, remove, components } = await setUp({ hangs: "GET" });
		const mock = new Server("mock", { protocol: new HttpProtocol<Api>(), listenAddress: { host: HOST, port: 0 } });
		const session = scenario({ name: "Users", components: [mock, ...components] }).session();
		let calls = 0;
		const run = await cancelled(session, probe, (test) => {
			test.use(mock).onRequest("getUser", GET).mockResponse(never);
			test.use(probe).on("message", never);
			test.use(real).request("getUser", GET);
			test.use(probe).run("a mock and a handler hang", async () => {
				fetch(`http://${HOST}:${mock.address.port}/users/7`, { signal: AbortSignal.timeout(5000) }).catch(() => {});
				probe.receive("message").catch(() => {});
				while (calls < 2 || backend.seen.length === 0) {
					await new Promise((done) => setTimeout(done, 5));
					calls =
						mock.runningHandlers(test.testCaseId ?? "").length + probe.runningHandlers(test.testCaseId ?? "").length;
				}
			});
		});
		const { duration } = await run(hasCleanup ? remove : undefined);

		expect(calls).toBe(2);
		expect(duration).toBeLessThan(700);
		expect(arrived(backend)).toEqual(hasCleanup ? ["GET", "DELETE"] : ["GET"]);
		await session.stop();
	});
});

describe("A request in stop() that nobody waits for", () => {
	it("arrives", async () => {
		const { backend, probe, remove, components } = await setUp();
		const users = scenario({ name: "Users", components }).stop(remove);
		const result = await users.run(testCase("passes", (test) => test.use(probe).run("work")));

		expect(result.error).toBeUndefined();
		expect(arrived(backend)).toEqual(["DELETE"]);
	});

	it("arrives after a cancel", async () => {
		const { backend, probe, remove, components } = await setUp();
		const session = scenario({ name: "Users", components }).stop(remove).session();
		await (await cancelled(session, probe))();

		expect((await session.stop()).error).toBeUndefined();
		expect(arrived(backend)).toEqual(["DELETE"]);
	});

	it("ends within its limit when no answer comes", async () => {
		const { backend, probe, remove, components } = await setUp({ hangs: "DELETE" });
		const users = scenario({ name: "Users", components }).stop(remove);
		const start = performance.now();
		await users.run(testCase("passes", (test) => test.use(probe).run("work")));

		expect(arrived(backend)).toEqual(["DELETE"]);
		expect(performance.now() - start).toBeLessThan(3000);
	});

	it("does not wait for a handler of init() that hangs", async () => {
		const { probe, components } = await setUp();
		const session = scenario({ name: "Users", components })
			.init((test) => test.use(probe).on("message", never))
			.stop((test) => test.use(probe).run("stop"))
			.session();
		await session.start();
		await session.runTestCase(
			testCase("passes", (test) => test.use(probe).run("work", () => void probe.receive("message")))
		);
		expect(probe.runningHandlers()).toHaveLength(1);
		const start = performance.now();
		await session.stop();

		expect(performance.now() - start).toBeLessThan(700);
	});
});
