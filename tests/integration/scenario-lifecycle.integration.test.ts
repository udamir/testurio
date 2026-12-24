/**
 * Life cycle of a scenario: init(), test cases, stop(), time limits and components of one test case.
 */

import {
	Client,
	DataSource,
	HttpProtocol,
	Publisher,
	Server,
	scenario,
	type TestCase,
	type TestResult,
	testCase,
} from "testurio";
import { describe, expect, it } from "vitest";
import { errorOf, expectCleanEnd } from "../helpers/clean-end";
import { getFreePort } from "../helpers/free-port";
import { Probe, type ProbeOptions } from "../helpers/probe-component";
import { createFakeAdapter } from "../mocks/fakeDSAdapter";
import { createFakeMQAdapter } from "../mocks/fakeMQAdapter";

interface Api {
	warm: { request: { method: "GET"; path: "/warm" }; response: { code: 200; body: { ok: boolean } } };
}

const never = () => new Promise<never>(() => {});
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function timed(run: Promise<TestResult>): Promise<{ result: TestResult; ms: number }> {
	const start = performance.now();
	const result = await run;
	return { result, ms: performance.now() - start };
}

function causesOf(error: unknown): unknown[] {
	return error instanceof Error ? [error, ...causesOf(error.cause)] : [];
}

function passes(name = "passes"): TestCase {
	return testCase(name, (test) => test.use(new Probe(`${name} probe`)).run("work"));
}

describe("init()", () => {
	it("T-SCN-01: its actions run once, in order, after the start and before the test cases", async () => {
		const port = await getFreePort();
		const log: string[] = [];
		const db = new DataSource("db", { adapter: createFakeAdapter() });
		const probe = new Probe("probe", { log });
		const server = new Server("srv", {
			protocol: new HttpProtocol<Api>(),
			listenAddress: { host: "127.0.0.1", port },
		});
		const client = new Client("cli", {
			protocol: new HttpProtocol<Api>(),
			targetAddress: { host: "127.0.0.1", port },
		});
		const components = [client, server, db, probe];
		const run = scenario({ name: "warm up", components }).init((test) => {
			test
				.use(server)
				.onRequest("warm", { method: "GET", path: "/warm" })
				.mockResponse(() => {
					log.push("warm");
					return { code: 200, body: { ok: true } };
				});
			test.use(db).exec("seed", async (rows) => {
				log.push(components.every((component) => component.isStarted()) ? "seed" : "seed too early");
				rows.set("row", 1);
			});
			test.use(probe).run("connect");
			test.use(client).request("warm", { method: "GET", path: "/warm" });
			test.use(client).onResponse("warm");
		});
		let row: unknown;

		const result = await run.run(
			testCase("reads", (test) => {
				test.use(probe).run("test case");
				test.use(db).exec("read", async (rows) => {
					row = rows.get("row");
				});
			})
		);

		expect(result.passed, result.error).toBe(true);
		expect(row).toBe(1);
		expect(log).toEqual(["probe started", "seed", "connect", "warm", "test case", "probe stopped"]);
	});

	it("T-SCN-02: a failing action ends the run, and every test case is reported as broken", async () => {
		const probe = new Probe("probe");
		const db = new DataSource("db", { adapter: createFakeAdapter() });
		const cause = new Error("no table");
		const run = scenario({ name: "seeded", components: [db, probe] }).init((test) => {
			test.use(probe).run("first");
			test.use(db).exec("seed", async () => {
				throw cause;
			});
			test.use(probe).run("third");
		});

		const result = await run.run([passes("a"), passes("b")]);

		expect(result.passed).toBe(false);
		expect(result.error).toMatch(/^init\(\) of scenario "seeded" failed in exec "seed": no table\n/);
		expect(result.testCases.map(({ name, status }) => [name, status])).toEqual([
			["a", "broken"],
			["b", "broken"],
		]);
		expect(result.testCases[0].failure?.code).toBe("ERR_INIT_FAILED");
		expect(causesOf(result.testCases[0].failure?.error)).toContain(cause);
		expect(result.testCases[1].error).toBe(result.error);
		expect(probe.log).toEqual(["probe started", "first", "probe stopped"]);
		expect([db, probe].map((component) => component.getState())).toEqual(["stopped", "stopped"]);
	});

	it("T-SCN-03: a component from use() lives until the end of the run", async () => {
		const added = new Probe("added");
		const run = scenario({ name: "adds" })
			.init((test) => test.use(added).run("init"))
			.stop((test) => test.use(added).run("stop"));

		const result = await run.run(
			[testCase("one", (test) => test.use(added).run("one"))],
			[testCase("two", (test) => test.use(added).run("two"))]
		);

		expect(result.passed, result.error).toBe(true);
		expect(added.log).toHaveLength(6);
		expect(added.log.slice(0, 2)).toEqual(["added started", "init"]);
		expect(added.log.slice(2, 4).sort()).toEqual(["one", "two"]);
		expect(added.log.slice(4)).toEqual(["stop", "added stopped"]);
	});
});

describe("timeout", () => {
	it("T-SCN-04: ends a step that never settles, and the next test case runs", async () => {
		const db = new DataSource("db", { adapter: createFakeAdapter() });
		const run = scenario({ name: "slow", components: [db], timeout: 200 });

		const { result, ms } = await timed(
			run.run([testCase("hangs", (test) => test.use(db).exec("lock", never)), passes()])
		);

		expect(ms).toBeGreaterThanOrEqual(195);
		expect(ms).toBeLessThan(400);
		expect(errorOf(result, "hangs")).toMatch(
			/^Test case "hangs" did not finish within 200 ms\. It was in exec "lock" for (19\d|2\d\d) ms\./
		);
		expect(result.testCases[0].failure?.code).toBe("ERR_TEST_TIMEOUT");
		expect(result.testCases[1].passed).toBe(true);
		expectCleanEnd(db);
	});

	it("T-SCN-05: names the function or registration that hangs", async () => {
		const port = await getFreePort();
		const protocol = () => new HttpProtocol<Api>();
		const db = new DataSource("db", { adapter: createFakeAdapter() });
		const server = new Server("srv", { protocol: protocol(), listenAddress: { host: "127.0.0.1", port } });
		const client = new Client("cli", { protocol: protocol(), targetAddress: { host: "127.0.0.1", port } });
		const stuck = new Probe("stuck", { onHook: never });
		// The connection of a request without an answer keeps the server from stopping
		const config = { name: "hangs", components: [db, server, client], timeout: 200, stopTimeout: 500 };
		const run = (test: TestCase) => scenario(config).run(test);

		const predicate = await run(
			testCase("predicate", (test) => {
				test
					.use(db)
					.exec("read", async () => 1)
					.assert(never);
			})
		);
		const registration = await run(testCase("registration", (test) => test.use(stuck).on("event")));
		const mock = await run(
			testCase("mock", (test) => {
				test.use(client).request("warm", { method: "GET", path: "/warm" });
				test.use(server).onRequest("warm", { method: "GET", path: "/warm" }).mockResponse(never);
				test.use(client).onResponse("warm");
			})
		);

		for (const result of [predicate, mock, registration]) {
			expect(result.testCases[0].failure?.code, errorOf(result) || "passed").toBe("ERR_TEST_TIMEOUT");
			expect(result.testCases[0].duration).toBeLessThan(400);
		}
		expect(errorOf(predicate)).toContain('Waiting for: the function given to assert() of step 1 exec "read"');
		expect(errorOf(mock)).toContain('the function given to mockResponse() of step 2 onRequest("warm")');
		expect(errorOf(registration)).toContain('It was in the registration of on("event")');
		expectCleanEnd(db, client, stuck);
	});

	it("T-SCN-06: aborts the signal of the step, and no handler of the test case starts after that", async () => {
		const probe = new Probe("probe");
		const seen: boolean[] = [];
		let handled = 0;
		const run = scenario({ name: "signal", components: [probe], timeout: 100 });
		const late = wait(300).then(() => probe.receive("event").catch(() => {}));

		const result = await run.run([
			testCase("long", (test) => {
				test.use(probe).on("event", () => handled++);
				test.use(probe).run("work", async ({ signal }) => {
					seen.push(signal?.aborted ?? true);
					await wait(300);
					seen.push(signal?.aborted ?? false);
				});
			}),
			testCase("next", (test) => test.use(probe).run("wait", () => wait(400).then(() => late))).after(() => {}),
		]);

		await wait(300);
		expect(result.testCases[0].failure?.code).toBe("ERR_TEST_TIMEOUT");
		expect(seen).toEqual([false, true]);
		expect(handled).toBe(0);
	});
});

describe("after()", () => {
	it("T-SCN-08: runs when a hook cannot be registered", async () => {
		const probe = new Probe("probe");
		const broken = new Probe("broken", { onHook: () => Promise.reject(new Error("no topic")) });
		const run = scenario({ name: "hooks", components: [probe, broken] });

		const result = await run.run(
			testCase("registers", (test) => {
				test.use(broken).on("event");
				test.use(probe).run("main");
			}).after((test) => {
				test.use(probe).run("clean 1");
				test.use(probe).run("clean 2");
			})
		);

		expect(probe.log).toEqual(["probe started", "clean 1", "clean 2", "probe stopped"]);
		expect(errorOf(result)).toMatch(/^no topic\n/);
		expect(result.testCases[0].steps.map(({ status }) => status)).toEqual(["broken", "skipped", "passed", "passed"]);
	});

	it("T-SCN-09: gets the limit again after a timeout; one that hangs is an additional error", async () => {
		const probe = new Probe("probe");
		const run = scenario({ name: "limits", components: [probe], timeout: 100 });
		const hanging = () => testCase("t", (test) => test.use(probe).run("main", never));

		const cleaned = await run.run(hanging().after((test) => test.use(probe).run("clean", () => wait(60))));
		const { result, ms } = await timed(
			run.run(hanging().after((test) => test.use(probe).run("clean for ever", never)))
		);

		expect(cleaned.testCases[0].steps.map(({ status }) => status)).toEqual(["broken", "passed"]);
		expect(cleaned.testCases[0].error).not.toContain("clean");
		expect(ms).toBeGreaterThanOrEqual(195);
		expect(ms).toBeLessThan(350);
		const [first, ...others] = errorOf(result).split("Errors in after():\n");
		expect(first).toContain('It was in run "main" for');
		expect(others).toEqual([expect.stringContaining('It was in run "clean for ever" for')]);
	});
});

describe("stop", () => {
	it("T-SCN-11: an adapter that cannot be disposed fails the run", async () => {
		const adapter = createFakeAdapter();
		adapter.dispose = () => Promise.reject(new Error("dispose failed"));
		const mq = Object.assign(createFakeMQAdapter(), {
			dispose: () => Promise.reject(new Error("still busy")),
		});
		const db = new DataSource("db", { adapter });
		const probe = new Probe("probe", { resources: [mq] });

		const result = await scenario({ name: "dispose", components: [db, probe] }).run(passes());

		expect(result.passed).toBe(false);
		expect(result.testCases[0].passed).toBe(true);
		expect(result.error?.split("\n")).toEqual([
			'DataSource "db" did not stop cleanly: dispose failed.',
			'Probe "probe" did not stop cleanly: still busy.',
		]);
		expect(probe.getState()).toBe("stopped");
	});

	it("T-SCN-12: does not wait longer than stopTimeout", async () => {
		const db = new DataSource("db", { adapter: Object.assign(createFakeAdapter(), { dispose: never }) });
		const probe = new Probe("probe");

		const { result, ms } = await timed(
			scenario({ name: "hangs", components: [db, probe], stopTimeout: 100 }).run(passes())
		);

		expect(result.error).toBe('DataSource "db" did not stop cleanly: no answer within 100 ms.');
		expect(ms).toBeLessThan(300);
		expect(probe.getState()).toBe("stopped");
	});

	it("T-SCN-13: every step of stop() runs, and an error in one fails the run", async () => {
		const probe = new Probe("probe");
		const run = scenario({ name: "cleans", components: [probe] }).stop((test) => {
			test.use(probe).run("drop table", () => Promise.reject(new Error("table is locked")));
			test.use(probe).run("second");
		});

		const result = await run.run(passes());

		expect(result.passed).toBe(false);
		expect(result.error).toMatch(/^stop\(\) of scenario "cleans" failed in run "drop table": table is locked\n/);
		expect(probe.log).toEqual(["probe started", "drop table", "second", "probe stopped"]);
	});

	it("T-SCN-15: clients stop first, then all servers at the same time", async () => {
		const log: string[] = [];
		const onStop = () => wait(200);
		const components = [
			new Probe("s1", { log, onStop }),
			new Probe("c", { log, role: "client" }),
			new Probe("s2", { log, onStop }),
		];
		let ended = 0;

		const result = await scenario({ name: "order", components }).run(
			testCase("t", (test) => {
				test.use(components[1]).run("end", () => {
					ended = performance.now();
				});
			})
		);

		expect(result.passed, result.error).toBe(true);
		expect(performance.now() - ended).toBeLessThan(350);
		expect(log.slice(-3)[0]).toBe("c stopped");
		expect(log.slice(-2).sort()).toEqual(["s1 stopped", "s2 stopped"]);
	});
});

describe("components of one test case", () => {
	it("T-SCN-17: are not left behind when the function given to testCase() throws", async () => {
		const first = new Probe("dyn");
		const second = new Probe("dyn");

		const result = await scenario({ name: "throws" }).run([
			testCase("throws", (test) => {
				test.use(first).run("work");
				throw new Error("typo");
			}),
			testCase("next", (test) => test.use(second).run("work")),
		]);

		expect(result.testCases.map(({ passed }) => passed)).toEqual([false, true]);
		expect(errorOf(result, "throws")).toMatch(/^typo\n/);
		expect(first.log).toEqual([]);
		expectCleanEnd(first, second);
	});

	it("T-SCN-18: stop when another one cannot start", async () => {
		const options: ProbeOptions = { role: "resource" };
		const create = () => [
			new Probe("a", options),
			new Probe("b", { ...options, onStart: () => Promise.reject(new Error("no license")) }),
		];
		const [a, b] = create();
		const again = new Probe("b", options);

		const result = await scenario({ name: "starts" }).run([
			testCase("fails", (test) => {
				test.use(a).run("work");
				test.use(b).run("work");
			}),
			testCase("next", (test) => test.use(again).run("work")),
		]);

		expect(a.log).toEqual(["a started", "a stopped"]);
		expect(errorOf(result, "fails")).toMatch(/^Probe "b" could not start: no license\./);
		expect(result.testCases[0].failure?.code).toBe("ERR_COMPONENT_START");
		expect(result.testCases[1].passed).toBe(true);
		expectCleanEnd(a, again);
	});

	it("T-SCN-19: fail the test case when they do not stop, and free their name", async () => {
		const first = new Probe("dyn", { onStop: () => Promise.reject(new Error("socket is busy")) });

		const result = await scenario({ name: "stops" }).run([
			testCase("fails", (test) => test.use(first).run("work")),
			testCase("next", (test) => test.use(new Probe("dyn")).run("work")),
		]);

		expect(result.testCases.map(({ passed }) => passed)).toEqual([false, true]);
		expect(errorOf(result, "fails")).toMatch(/^Probe "dyn" did not stop cleanly: socket is busy\./);
		expect(result.testCases[0].failure?.code).toBe("ERR_COMPONENT_STOP");
	});

	it("T-SCN-20: have names of their own in parallel test cases", async () => {
		const probes = [new Probe("dyn"), new Probe("dyn")];

		const result = await scenario({ name: "names" }).run(
			...probes.map((probe, index) => testCase(`t${index}`, (test) => test.use(probe).run("work", () => wait(20))))
		);

		expect(result.passed, result.error ?? errorOf(result)).toBe(true);
		for (const { log } of probes) expect(log).toEqual(["dyn started", "work", "dyn stopped"]);
	});

	it("T-SCN-21: start once and stop after the last test case that uses them", async () => {
		const shared = new Probe("dyn", { onStart: () => wait(30) });
		const use = (name: string, ms: number) => testCase(name, (test) => test.use(shared).run(name, () => wait(ms)));

		const result = await scenario({ name: "shared" }).run(use("short", 10), use("long", 80));

		expect(result.passed, errorOf(result)).toBe(true);
		expect(shared.log[0]).toBe("dyn started");
		expect(shared.log.slice(1, 3).sort()).toEqual(["long", "short"]);
		expect(shared.log.slice(3)).toEqual(["dyn stopped"]);
	});

	it("T-SCN-25: are enough for a scenario without components", async () => {
		const mq = createFakeMQAdapter();
		const publisher = new Publisher("pub", { adapter: mq });

		const result = await scenario({ name: "empty" }).run(
			testCase("publishes", (test) => test.use(publisher).publish("topic", { n: 1 }))
		);

		expect(result.passed, errorOf(result)).toBe(true);
		expectCleanEnd(publisher);
	});
});
