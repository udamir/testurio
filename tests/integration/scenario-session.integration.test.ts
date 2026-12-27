/**
 * A scenario that a runner drives: start, one test case at a time, cancel, stop.
 */

import {
	Client,
	HttpProtocol,
	Server,
	scenario,
	type TestCase,
	type TestCaseResult,
	type TestReporter,
	type TestResult,
	testCase,
} from "testurio";
import type { SessionRunOptions } from "testurio/internal";
import { describe, expect, it } from "vitest";
import { expectCleanEnd } from "../helpers/clean-end";
import { getFreePort } from "../helpers/free-port";
import { listen } from "../helpers/http-peers";
import { Probe, type ProbeOptions } from "../helpers/probe-component";

interface Api {
	getUser: { request: { method: "GET"; path: "/user" }; response: { code: 200; body: { id: number } } };
}

const GET = { method: "GET", path: "/user" } as const;
const never = () => new Promise<never>(() => {});
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const timers = () => process.getActiveResourcesInfo().filter((name) => name === "Timeout").length;

async function httpPair() {
	const address = { host: "127.0.0.1", port: await getFreePort() };
	const server = new Server("backend", { protocol: new HttpProtocol<Api>(), listenAddress: address });
	const client = new Client("api", { protocol: new HttpProtocol<Api>(), targetAddress: address });
	/** @param delay - Of the answer (ms) */
	const getUser = (name: string, id = 1, delay = 0): TestCase =>
		testCase(name, (test) => {
			test.use(client).request("getUser", GET);
			test
				.use(server)
				.onRequest("getUser", GET)
				.delay(delay)
				.mockResponse(() => ({ code: 200, body: { id: 1 } }));
			test
				.use(client)
				.onResponse("getUser")
				.timeout(70_000)
				.assert("has the id", ({ body }) => body.id === id);
		});
	return { address, server, client, components: [server, client], getUser };
}

/** With setup work that needs all hooks of a test case */
class PreparedProbe extends Probe {
	constructor(
		name: string,
		private readonly onReady: () => unknown,
		options?: ProbeOptions
	) {
		super(name, options);
	}

	async afterHooksRegistered(): Promise<void> {
		await this.onReady();
	}
}

/** Calls `begun` when its step runs, which never ends by itself */
function endless(name: string, probe: Probe, begun: () => void = () => {}): TestCase {
	return testCase(name, (test) =>
		test.use(probe).run("waits", () => {
			begun();
			return never();
		})
	);
}

/** Resolves when the returned function is called */
function signalOf(): { reached: Promise<void>; reach: () => void } {
	const { promise, resolve } = Promise.withResolvers<void>();
	return { reached: promise, reach: () => resolve() };
}

/** What two runs have in common: everything but ids, times and stacks */
function outcome({ testCases, passed, error, warnings, summary }: TestResult): unknown {
	return { passed, error, warnings, passRate: summary?.passRate, testCases: testCases.map(caseOutcome) };
}

function caseOutcome({ name, status, error, steps }: TestCaseResult): unknown {
	const withoutDate = (text = "") => text.replace(/"date": .*/g, "");
	return {
		name,
		status,
		error: withoutDate(error),
		steps: steps.map(({ type, status, error }) => ({ type, status, error: withoutDate(error) })),
	};
}

describe("session()", () => {
	it("T-01: starts once, runs one test case at a time and stops once, with the results of run()", async () => {
		const { components, getUser } = await httpPair();
		const log: string[] = [];
		const probe = new Probe("probe", { log });
		const users = scenario({ name: "Users", components: [...components, probe] })
			.init((test) => test.use(probe).run("init"))
			.stop((test) => test.use(probe).run("stop"));
		const events: string[] = [];
		const reporter: TestReporter = {
			name: "events",
			onStart: () => void events.push("start"),
			onTestCaseComplete: ({ name }) => void events.push(name),
			onComplete: () => void events.push("complete"),
		};
		users.addReporter(reporter);
		const cases = [getUser("passes"), getUser("fails", 2)];

		const session = users.session();
		expect(session.name).toBe("Users");
		expect(await session.start()).toBeUndefined();
		const first = await session.runTestCase(cases[0]);
		const second = await session.runTestCase(cases[1]);
		const result = await session.stop();

		expect([first.status, second.status]).toEqual(["passed", "failed"]);
		expect(second.error).toContain("has the id");
		expect(result.testCases).toEqual([first, second]);
		expect(result).toMatchObject({ name: "Users", passed: false, passedTests: 1, failedTests: 1 });
		const once = ["probe started", "init", "stop", "probe stopped"];
		expect(log).toEqual(once);
		expect(events).toEqual(["start", "passes", "fails", "complete"]);
		expectCleanEnd(...components, probe);

		const again = await users.run(cases);
		expect(outcome(result)).toEqual(outcome(again));
		expect(log).toEqual([...once, ...once]);
	});

	it("T-01: its options add to those of the scenario", async () => {
		const run = async (
			config: { timeout?: number; failOnWarnings?: boolean },
			options: { timeout?: number; defaultTimeout?: number; failOnWarnings?: boolean }
		) => {
			const probe = new Probe("probe");
			const session = scenario({ name: "options", components: [probe], ...config }).session(options);
			await session.start();
			const slow = await session.runTestCase(
				testCase("slow", (test) => test.use(probe).run("waits", () => new Promise((done) => setTimeout(done, 200))))
			);
			const unused = await session.runTestCase(
				testCase("unused", (test) => {
					test.use(probe).on("message");
					test.use(probe).run("work");
				})
			);
			await session.stop();
			return [slow.failure?.code, unused.status];
		};

		expect(await run({}, {})).toEqual([undefined, "passed"]);
		expect(await run({}, { defaultTimeout: 50 })).toEqual(["ERR_TEST_TIMEOUT", "passed"]);
		expect(await run({ timeout: 0 }, { defaultTimeout: 50 })).toEqual([undefined, "passed"]);
		expect(await run({ timeout: 5000 }, { timeout: 50, defaultTimeout: 5000 })).toEqual(["ERR_TEST_TIMEOUT", "passed"]);
		expect(await run({ timeout: 50 }, { timeout: 0 })).toEqual([undefined, "passed"]);
		expect(await run({}, { failOnWarnings: true })).toEqual([undefined, "failed"]);
		expect(await run({ failOnWarnings: true }, { failOnWarnings: false })).toEqual([undefined, "failed"]);
	});

	it("T-02: a failed start is returned, its test cases are broken and stop() does not run", async () => {
		const { address, components, getUser } = await httpPair();
		await listen((await import("node:http")).createServer(), address.port);
		const log: string[] = [];
		const probe = new Probe("probe", { log });
		const users = scenario({ name: "Users", components: [...components, probe] }).stop((test) =>
			test.use(probe).run("stop")
		);
		const session = users.session();

		const error = await session.start();
		expect(error).toMatchObject({ code: "ERR_COMPONENT_START" });
		const result = await session.runTestCase(getUser("cannot run"));
		expect(result).toMatchObject({ status: "broken", passed: false, steps: [] });
		expect(result.error).toContain(error?.message);

		const end = await session.stop();
		expect(end).toMatchObject({ passed: false, testCases: [result] });
		expect(end.error).toContain(error?.message);
		expect(log).not.toContain("stop");
		expectCleanEnd(...components, probe);
	});

	it("T-51: `onError` gets the errors of the start and of the stop, in their order", async () => {
		const errors: string[] = [];
		const onError = ({ message }: Error) => {
			errors.push(message);
		};
		const probe = new Probe("probe");
		const passes = testCase("passes", (test) => test.use(probe).run("work"));

		const broken = scenario({ name: "Users", components: [probe] }).init(() => {
			throw new Error("no data");
		});
		const first = broken.session({ onError });
		await first.start();
		expect(errors).toEqual([expect.stringContaining("no data")]);
		await first.stop();
		expect(errors).toHaveLength(1);

		const late = scenario({ name: "Users", components: [probe] }).stop(() => {
			throw new Error("no cleanup");
		});
		const second = late.session({ onError });
		await second.start();
		await second.runTestCase(passes);
		expect(errors).toHaveLength(1);
		await second.stop();
		expect(errors.slice(1)).toEqual([expect.stringContaining("no cleanup")]);
	});

	it("T-03: a scenario runs once at a time", async () => {
		const probe = new Probe("probe");
		const users = scenario({ name: "Users", components: [probe] });
		const passes = testCase("passes", (test) => test.use(probe).run("work"));
		const session = users.session();
		const text =
			'Scenario "Users" is already running.\n' +
			"  Fix: await the first run(), or pass all test cases to one call: run(a, b) runs them in parallel, run([a, b]) one after another.";

		expect(() => users.session()).toThrow(expect.objectContaining({ code: "ERR_SCENARIO_RUNNING", message: text }));
		await session.start();
		await expect(users.run(passes)).rejects.toMatchObject({ code: "ERR_SCENARIO_RUNNING", message: text });
		expect((await session.runTestCase(passes)).status).toBe("passed");

		const stopping = session.stop();
		expect(() => users.session()).toThrow(text);
		await stopping;
		expect((await users.run(passes)).passed).toBe(true);
	});

	it("T-03: a run that cannot be created leaves the scenario usable", async () => {
		const probe = new Probe("probe");
		const passes = testCase("passes", (test) => test.use(probe).run("work"));
		const components = [probe];
		const users = scenario({ name: "Users", components });
		// Changed after the check of the config
		components.length = 2;
		await expect(users.run(passes)).rejects.toThrow(TypeError);
		expect(() => users.session()).toThrow(TypeError);
		components.length = 1;
		expect((await users.run(passes)).passed).toBe(true);
		await users.session().stop();
	});

	it("T-03: runTestCase() needs a started session, and stop() has one result", async () => {
		const probe = new Probe("probe");
		const users = scenario({ name: "Users", components: [probe] });
		const passes = testCase("passes", (test) => test.use(probe).run("work"));
		const session = users.session();
		const refused = (state: string, method = "runTestCase", fix = "make a new one with session().") => ({
			code: "ERR_NOT_STARTED",
			message: `Scenario "Users" is not started (state: ${state}), ${method}() needs a running session.\n  Fix: ${fix}`,
		});

		await expect(session.runTestCase(passes)).rejects.toMatchObject(
			refused("created", "runTestCase", "await start() before it.")
		);
		await session.start();
		const result = await session.stop();
		expect(result).toMatchObject({ passed: true, totalTests: 0, warnings: [] });
		await expect(session.runTestCase(passes)).rejects.toMatchObject(refused("stopped"));
		await expect(session.start()).rejects.toMatchObject(refused("stopped", "start"));

		// Also while the scenario runs again
		const next = users.session();
		await next.start();
		expect(await session.stop()).toBe(result);
		expect(() => users.session()).toThrow("already running");
		await next.stop();
	});
});

describe("cancel()", () => {
	it("T-04: ends the step that runs, and the steps of after() and stop() run", async () => {
		const { components, getUser } = await httpPair();
		const log: string[] = [];
		const probe = new Probe("probe", { log });
		const users = scenario({ name: "Users", components: [...components, probe] }).stop((test) =>
			test.use(probe).run("stop")
		);
		const session = users.session();
		await session.start();
		const waiting = signalOf();
		const slow = getUser("slow", 1, 60_000).after((test) => {
			test.use(probe).run("after 1");
			test.use(probe).run("after 2");
		});

		const running = session.runTestCase(slow, {
			onStepStart: ({ type }) => type === "onResponse" && waiting.reach(),
		});
		await waiting.reached;
		const start = performance.now();
		session.cancel(new Error("stopped by the user"));
		const result = await running;
		expect(performance.now() - start).toBeLessThan(1000);

		expect(result.status).toBe("broken");
		expect(result.error).toContain("stopped by the user");
		expect(result.steps.map(({ status }) => status)).toEqual(["passed", "passed", "broken", "passed", "passed"]);
		const end = await session.stop();
		expect(end.error).toBeUndefined();
		expect(log).toEqual(["probe started", "after 1", "after 2", "stop", "probe stopped"]);
		expectCleanEnd(...components, probe);
	});

	it("T-04: the signal of one test case ends only this one", async () => {
		const probe = new Probe("probe");
		const session = scenario({ name: "Users", components: [probe] }).session();
		await session.start();
		const waiting = signalOf();
		const controller = new AbortController();
		const log: string[] = [];
		const cancelled = session.runTestCase(
			endless("cancelled", probe, waiting.reach).after((test) => test.use(probe).run("after", () => log.push("after"))),
			{ signal: controller.signal }
		);
		const other = session.runTestCase(
			testCase("other", (test) => test.use(probe).run("waits", () => new Promise((done) => setTimeout(done, 100))))
		);
		await waiting.reached;
		controller.abort(new Error("only this one"));

		expect(await cancelled).toMatchObject({ status: "broken", error: expect.stringContaining("only this one") });
		expect(log).toEqual(["after"]);
		expect((await other).status).toBe("passed");
		expect((await session.stop()).testCases).toHaveLength(2);
	});

	it("T-05: after(), stop() and a component that never end are given up after their limits", async () => {
		const stuck = new Probe("stuck", { onStop: never });
		const probe = new Probe("probe");
		const session = scenario({ name: "Users", components: [probe, stuck], stopTimeout: 200, timeout: 60_000 })
			.stop((test) => test.use(probe).run("stop forever", never))
			.session();
		await session.start();
		const waiting = signalOf();
		const running = session.runTestCase(
			endless("slow", probe, waiting.reach).after((test) => {
				test.use(probe).run("after forever", never);
				test.use(probe).run("after it");
			})
		);
		await waiting.reached;
		const start = performance.now();
		session.cancel(new Error("stopped by the user"));
		const result = await running;
		const end = await session.stop();
		expect(performance.now() - start).toBeLessThan(1500);

		expect(result.error).toContain("stopped by the user");
		expect(result.error).toContain('Test case "slow" did not finish within 200 ms. It was in run "after forever"');
		expect(result.steps.map(({ status }) => status)).toEqual(["broken", "broken", "skipped"]);
		expect(end.passed).toBe(false);
		expect(end.error).toContain('"stop()" did not finish within 200 ms');
		expect(end.error).toContain('"stuck" did not stop cleanly: no answer within 200 ms.');
		expectCleanEnd(probe);
	});

	it("T-05: a cancel shortens an after() and a stop() that run already, but not below their own limit", async () => {
		const probe = new Probe("probe");
		const inAfter = signalOf();
		const inStop = signalOf();
		const waitIn = (signal: { reach: () => void }) => () => {
			signal.reach();
			return never();
		};
		const session = scenario({ name: "Users", components: [probe], stopTimeout: 200 })
			.stop((test) => test.use(probe).run("stop forever", waitIn(inStop)))
			.session();
		await session.start();
		const running = session.runTestCase(
			testCase("cleans up", (test) => test.use(probe).run("work")).after((test) =>
				test.use(probe).run("after forever", waitIn(inAfter))
			)
		);
		await inAfter.reached;
		session.cancel();
		expect((await running).error).toContain("within 200 ms");
		const stopping = session.stop();
		await inStop.reached;
		session.cancel();
		expect((await stopping).error).toContain("within 200 ms");

		// The limit of the scenario is the shorter one, and 0 is no limit
		const short = scenario({ name: "Short", components: [probe], stopTimeout: 0, timeout: 150 }).session();
		await short.start();
		short.cancel();
		const result = await short.runTestCase(
			testCase("short", (test) => test.use(probe).run("work")).after((test) =>
				test.use(probe).run("after forever", never)
			)
		);
		expect(result.error).toContain("within 150 ms");
		await short.stop();
	});

	it("T-05: without a cancel, after() and stop() are not limited by stopTimeout", async () => {
		const probe = new Probe("probe");
		const users = scenario({ name: "Users", components: [probe], stopTimeout: 50 }).stop((test) =>
			test.use(probe).run("slow stop", () => wait(200))
		);
		const slow = testCase("slow", (test) => test.use(probe).run("work")).after((test) =>
			test.use(probe).run("slow after", () => wait(200))
		);
		const session = users.session();
		await session.start();
		expect((await session.runTestCase(slow)).error).toBeUndefined();
		expect((await session.stop()).error).toBeUndefined();
		expect((await users.run(slow)).error).toBeUndefined();
	});

	it("T-05: ends an init() that hangs after its limit, and stop() runs", async () => {
		const before = timers();
		const log: string[] = [];
		const probe = new Probe("probe", { log });
		const session = scenario({ name: "Users", components: [probe], stopTimeout: 100 })
			.init((test) => {
				test.use(probe).run("hangs", never);
				test.use(probe).run("next");
			})
			.stop((test) => test.use(probe).run("stop"))
			.session();
		const starting = session.start();
		await wait(20);
		session.cancel(new Error("stopped by the user"));

		const error = await starting;
		const text = 'init() of scenario "Users" failed in run "hangs": no answer within 100 ms after the cancel';
		expect(error?.message).toContain(text);
		expect((await session.runTestCase(testCase("a", (test) => test.use(probe).run("work")))).status).toBe("broken");
		expect((await session.stop()).error).toContain(text);
		expect(log).toEqual(["probe started", "hangs", "stop", "probe stopped"]);
		expect(timers()).toBeLessThanOrEqual(before);
		expectCleanEnd(probe);
	});

	it("T-05: ends the start of a component that hangs after its limit, and starts nothing later", async () => {
		const log: string[] = [];
		const hanging = signalOf();
		// Servers start before clients
		const slow = new Probe("slow", { log, onStart: () => hanging.reached });
		const quick = new Probe("quick", { log });
		const later = new Probe("later", { log, role: "client" });
		const session = scenario({ name: "Users", components: [slow, quick, later], stopTimeout: 100 })
			.init((test) => test.use(quick).run("init"))
			.stop((test) => test.use(quick).run("stop"))
			.session();
		const starting = session.start();
		await wait(20);
		session.cancel(new Error("stopped by the user"));
		const end = await session.stop();

		expect(await starting).toMatchObject({ code: "ERR_COMPONENT_START", details: { component: "slow" } });
		expect(end.error).toBe('Probe "slow" could not start: no answer within 100 ms after the cancel.');
		expect(log).toEqual(["quick started", "quick stopped"]);

		// It stops when it is up at last
		hanging.reach();
		await wait(20);
		expect(log.slice(2)).toEqual(["slow started", "slow stopped"]);
		expectCleanEnd(slow, quick);
	});

	it("T-05: an init() that is slow but ends in time counts, and its hooks still work in after()", async () => {
		const { server, client, components } = await httpPair();
		const probe = new Probe("probe");
		const session = scenario({ name: "Users", components: [...components, probe], stopTimeout: 2000 })
			.init((test) => {
				test
					.use(server)
					.onRequest("getUser", GET)
					.mockResponse(() => ({ code: 200, body: { id: 7 } }));
				test.use(probe).run("slow", () => wait(100));
			})
			.session();
		const starting = session.start();
		await wait(20);
		session.cancel();
		expect(await starting).toBeUndefined();
		const result = await session.runTestCase(
			testCase("cancelled", (test) => test.use(probe).run("work")).after((test) => {
				test.use(client).request("getUser", GET);
				test
					.use(client)
					.onResponse("getUser")
					.assert("is of init()", ({ body }) => body.id === 7);
			})
		);
		expect(result.steps.map(({ status }) => status)).toEqual(["skipped", "passed", "passed"]);
		expect(result.error).toContain("The run was cancelled.");
		expect((await session.stop()).error).toBeUndefined();
	});

	it("T-05: ends the start of a component that stop() adds", async () => {
		const probe = new Probe("probe");
		const extra = new Probe("extra", { onStart: never });
		const session = scenario({ name: "Users", components: [probe], stopTimeout: 100 })
			.stop((test) => test.use(extra).run("never"))
			.session();
		await session.start();
		session.cancel();
		const { error } = await session.stop();
		expect(error).toContain('Probe "extra" could not start: no answer within 100 ms after the cancel');
	});

	/** after() with an answer that needs its own hooks */
	async function pairWithCleanup() {
		const pair = await httpPair();
		const cleanUp = (testCase: TestCase) =>
			testCase.after((test) => {
				test.use(pair.client).request("getUser", GET);
				test
					.use(pair.server)
					.onRequest("getUser", GET)
					.mockResponse(() => ({ code: 200, body: { id: 3 } }));
				test
					.use(pair.client)
					.onResponse("getUser")
					.assert("is of after()", ({ body }) => body.id === 3);
			});
		return { ...pair, cleanUp };
	}

	it("T-06: after() has its hooks when the test case was cancelled before it began", async () => {
		const { components, cleanUp } = await pairWithCleanup();
		const probe = new Probe("probe");
		const session = scenario({ name: "Users", components: [...components, probe] }).session();
		await session.start();
		session.cancel(new Error("stopped by the user"));
		for (const hasHook of [true, false]) {
			const result = await session.runTestCase(
				cleanUp(
					testCase("cancelled", (test) => {
						if (hasHook) test.use(probe).on("message");
						test.use(probe).run("work");
					})
				)
			);
			expect(result.steps.slice(-3).map(({ status }) => status)).toEqual(["passed", "passed", "passed"]);
			expect(result.error).toContain("stopped by the user");
			expect(result.error).not.toContain("Errors in after()");
		}
		expect(probe.log).not.toContain("work");
		expect((await session.stop()).error).toBeUndefined();
	});

	it("T-06: after() waits for its hooks and their setup when the cancel comes in between", async () => {
		const log: string[] = [];
		const onReady = async () => {
			await wait(50);
			log.push("ready");
		};
		const probe = new PreparedProbe("probe", onReady, { log, onHook: () => wait(100) });
		const session = scenario({ name: "Users", components: [probe], stopTimeout: 5000 }).session();
		await session.start();
		const running = session.runTestCase(
			testCase("cancelled", (test) => test.use(probe).run("work")).after((test) => {
				test.use(probe).run("sends", () => probe.receive("message"));
				test.use(probe).on("message", () => log.push("received"));
			})
		);
		await wait(20);
		session.cancel(new Error("stopped by the user"));
		const { steps, error } = await running;
		expect(steps.map(({ status }) => status)).toEqual(["broken", "passed", "passed"]);
		expect(error).not.toContain("Errors in after()");
		expect(log).toEqual(["probe started", "ready", "sends", "received"]);
		await session.stop();
	});

	it("T-06: an error in the setup of the hooks of after() belongs to their step", async () => {
		const fail = () => {
			throw new Error("no topic");
		};
		const probe = new PreparedProbe("probe", fail);
		const session = scenario({ name: "Users", components: [probe] }).session();
		await session.start();
		session.cancel();
		const { steps } = await session.runTestCase(
			testCase("cancelled", (test) => test.use(probe).run("work")).after((test) => {
				test.use(probe).run("first");
				test.use(probe).on("message");
			})
		);
		expect(steps.map(({ status }) => status)).toEqual(["skipped", "passed", "broken"]);
		expect(steps[2].error).toContain("no topic");
		await session.stop();
	});

	it("T-06: components of a cancelled test case do not start later", async () => {
		const log: string[] = [];
		// Servers start before clients
		const slow = new Probe("slow", { log, onStart: () => wait(100) });
		const later = new Probe("later", { log, role: "client" });
		const session = scenario({ name: "Users" }).session();
		await session.start();
		const running = session.runTestCase(
			testCase("cancelled", (test) => {
				test.use(slow).run("work");
				test.use(later).run("work");
			})
		);
		await wait(20);
		session.cancel();
		await running;
		await session.stop();
		await wait(50);
		expect(log).toEqual(["slow started", "slow stopped"]);
		expectCleanEnd(slow);
	});

	it("T-06: a registration for after() that never ends leaves time for its other steps", async () => {
		const probe = new Probe("probe", { onHook: never });
		const session = scenario({ name: "Users", components: [probe], stopTimeout: 100 }).session();
		await session.start();
		session.cancel(new Error("stopped by the user"));
		const { steps, error } = await session.runTestCase(
			testCase("cancelled", (test) => test.use(probe).run("work")).after((test) => {
				test.use(probe).run("first");
				test.use(probe).on("message");
			})
		);
		expect(steps.map(({ status }) => status)).toEqual(["skipped", "passed", "broken"]);
		expect(error).toContain("the setup of after() did not end within 50 ms");
		await session.stop();
	});

	it("T-06: after() has its hooks when the time ends while the components start", async () => {
		const { components, cleanUp } = await pairWithCleanup();
		const own = new Probe("own", { onStart: () => wait(300) });
		const { testCases } = await scenario({ name: "Users", components, timeout: 100 }).run(
			cleanUp(testCase("too slow", (test) => test.use(own).run("work")))
		);
		expect(testCases[0].steps.map(({ status }) => status)).toEqual(["skipped", "passed", "passed", "passed"]);
		expect(testCases[0].failure?.code).toBe("ERR_TEST_TIMEOUT");
		expect(testCases[0].error).not.toContain("Errors in after()");
	});

	it("T-06: hooks of init() that were not used are no warning after a cancel", async () => {
		const probe = new Probe("probe");
		const session = scenario({ name: "Users", components: [probe], failOnWarnings: true })
			.init((test) => test.use(probe).on("message"))
			.session();
		await session.start();
		session.cancel();
		await session.runTestCase(testCase("cancelled", (test) => test.use(probe).run("work")));
		const end = await session.stop();
		expect(end.warnings).toEqual([]);
		expect(end.error).toBeUndefined();
	});

	it("T-06: a cancel before the start, twice and after the end changes nothing else", async () => {
		const log: string[] = [];
		const probe = new Probe("probe", { log });
		const session = scenario({ name: "Users", components: [probe] })
			.stop((test) => test.use(probe).run("stop"))
			.session();
		session.cancel(new Error("too early"));
		session.cancel(new Error("again"));
		expect(await session.start()).toBeUndefined();
		const result = await session.runTestCase(
			testCase("never runs", (test) => test.use(probe).run("work")).after((test) => test.use(probe).run("after"))
		);
		expect(result).toMatchObject({ status: "broken", error: expect.stringContaining("too early") });
		const end = await session.stop();
		session.cancel(new Error("too late"));
		expect(await session.stop()).toBe(end);
		expect(end.error).toBeUndefined();
		expect(log).toEqual(["probe started", "after", "stop", "probe stopped"]);
		expectCleanEnd(probe);
	});

	it("T-06: stop() while the start or a test case runs waits for it, and without a start it ends at once", async () => {
		const log: string[] = [];
		const slowStart = () => new Promise((done) => setTimeout(done, 100));
		const probe = new Probe("probe", { log, onStart: slowStart });
		const users = scenario({ name: "Users", components: [probe] }).stop((test) => test.use(probe).run("stop"));

		const running = users.session();
		await running.start();
		const waiting = signalOf();
		const result = running.runTestCase(
			endless("slow", probe, waiting.reach).after((test) => test.use(probe).run("after"))
		);
		await waiting.reached;
		const end = await running.stop();
		expect(end.testCases).toEqual([await result]);
		expect(end.testCases[0].error).toContain("The test case was still running when its scenario was stopped.");
		expect(log).toEqual(["probe started", "waits", "after", "stop", "probe stopped"]);

		log.length = 0;
		const starting = users.session();
		const started = starting.start();
		await starting.stop();
		expect(await started).toBeUndefined();
		expect(log).toEqual(["probe started", "stop", "probe stopped"]);

		log.length = 0;
		expect(await users.session().stop()).toMatchObject({ passed: true, totalTests: 0 });
		expect(log).toEqual([]);
		expectCleanEnd(probe);
	});
});

describe("step callbacks", () => {
	it("T-07: each of five parallel runs of one test case gets only its own steps", async () => {
		const probe = new Probe("probe");
		let runs = 0;
		const same = testCase("same", (test) => {
			const run = ++runs;
			const pause = () => new Promise((done) => setTimeout(done, 20 * (run % 3)));
			for (const step of [1, 2, 3]) test.use(probe).run(`run ${run} step ${step}`, pause);
		});
		const session = scenario({ name: "Users", components: [probe] }).session();
		await session.start();

		const seen = await Promise.all(
			Array.from({ length: 5 }, async () => {
				const started: string[] = [];
				const completed: string[] = [];
				const options: SessionRunOptions = {
					onStepStart: ({ description }) => started.push(description),
					onStepComplete: ({ description, status }) => completed.push(`${description} ${status}`),
				};
				const { steps } = await session.runTestCase(same, options);
				const own = steps.map(({ description }) => description);
				expect(started).toEqual(own);
				expect(completed).toEqual(own.map((description) => `${description} passed`));
				return own;
			})
		);
		await session.stop();
		expect(new Set(seen.flat()).size).toBe(15);
	});

	it.each([
		"onStepStart",
		"onStepComplete",
	] as const)("T-07: an error in %s() is a warning, and the test case goes on", async (method) => {
		const log: string[] = [];
		const common = new Probe("common", { log });
		const own = new Probe("own", { log });
		const session = scenario({ name: "Users", components: [common], timeout: 60_000, failOnWarnings: true }).session();
		await session.start();
		const before = timers();
		const run = (callback: () => void) =>
			session.runTestCase(
				testCase("goes on", (test) => {
					test.use(own).run("first");
					test.use(own).run("second");
				}).after((test) => test.use(common).run("after")),
				{ [method]: callback }
			);
		const result = await run(() => {
			throw new Error("callback broke");
		});
		expect(result.error).toBeUndefined();
		expect(result.steps.map(({ status }) => status)).toEqual(["passed", "passed", "passed"]);
		expect(log.slice(1)).toEqual(["own started", "first", "second", "after", "own stopped"]);
		expect(own.getState()).toBe("stopped");
		expect(timers()).toBeLessThanOrEqual(before);
		expect((await run(() => Promise.reject(new Error("later")))).passed).toBe(true);

		const end = await session.stop();
		expect(end.passed).toBe(true);
		expect(end.warnings.map(({ message }) => message)).toEqual([
			`Reporter "runner" failed in ${method}(): callback broke. The result of the run is not affected.`,
		]);
	});
});
