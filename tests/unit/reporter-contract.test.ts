/**
 * What reporters get, and what they cannot break.
 */

import { stripVTControlCharacters } from "node:util";
import {
	CompositeReporter,
	ConsoleReporter,
	type EventRef,
	JsonReporter,
	SilentReporter,
	scenario,
	type TestReporter,
	type TestResult,
	testCase,
} from "testurio";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReporterQueue } from "../../packages/core/src/recording/reporter-queue";
import { expectCleanEnd } from "../helpers/clean-end";
import { Probe } from "../helpers/probe-component";

const METHODS = [
	"onStart",
	"onTestCaseStart",
	"onStepStart",
	"onStepComplete",
	"onTestCaseComplete",
	"onComplete",
	"onError",
] as const;
const ref: EventRef = { scenario: { id: "scenario_1", name: "s" } };
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const fail = () => Promise.reject(new Error("no answer"));

/** A reporter that calls `note` for every event */
function reporterOf(name: string, note: (method: string, event: unknown) => void | Promise<void>): TestReporter {
	const methods = METHODS.map((method) => [method, (event: unknown) => note(method, event)]);
	return { name, ...Object.fromEntries(methods) };
}

/** The parts of a result that do not change from run to run */
function outcome({ passed, error, testCases }: TestResult) {
	return { passed, error, testCases: testCases.map(({ name, status, error }) => ({ name, status, error })) };
}

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("a reporter that fails", () => {
	const run = async (...reporters: TestReporter[]) => {
		const probe = new Probe("p");
		const broken = new Probe("broken", { onStop: () => Promise.reject(new Error("busy")) });
		const run = scenario({ name: "s", components: [probe, broken] });
		for (const reporter of reporters) run.addReporter(reporter);
		const result = await run.run(testCase("t", (test) => test.use(probe).run("work")));
		expectCleanEnd(probe);
		return result;
	};

	it("T-RPT-01: gives a warning for each method, and changes nothing else", async () => {
		const events: string[] = [];
		const next = reporterOf("next", (method) => void events.push(method));
		const alone = await run(reporterOf("next", () => {}));

		for (const failing of [
			() => {
				throw new Error("disk is full");
			},
			() => Promise.reject(new Error("disk is full")),
		]) {
			events.length = 0;
			const result = await run(reporterOf("bad", failing), next);

			expect(outcome(result)).toEqual(outcome(alone));
			expect(events).toEqual([
				"onStart",
				"onTestCaseStart",
				"onStepStart",
				"onStepComplete",
				"onTestCaseComplete",
				"onError",
				"onComplete",
			]);
			expect(result.warnings.map(({ code, details }) => [code, details.reporter, details.method])).toEqual(
				events.map((method) => ["WARN_REPORTER_FAILED", "bad", method])
			);
			expect(result.warnings[0].message).toBe(
				'Reporter "bad" failed in onStart(): disk is full. The result of the run is not affected.'
			);
		}
	});

	it("T-RPT-02: is waited for, but not for ever", async () => {
		let written = false;
		await run({
			name: "slow",
			onComplete: async () => {
				await wait(100);
				written = true;
			},
		});
		expect(written).toBe(true);

		const warnings: TestResult["warnings"] = [];
		const queue = new ReporterQueue(
			[{ name: "stuck", onError: () => new Promise(() => {}) }],
			warnings,
			undefined,
			100
		);
		const start = performance.now();
		for (let n = 0; n < 3; n++) queue.send("onError", new Error("x"), ref);
		await queue.settled();

		expect(performance.now() - start).toBeGreaterThanOrEqual(95);
		expect(performance.now() - start).toBeLessThan(200);
		expect(warnings.map(({ message }) => message)).toEqual([
			'Reporter "stuck" failed in onError(): no answer within 100 ms. The result of the run is not affected.',
		]);
	});

	it("T-RPT-02: a hanging onComplete costs its limit once, not for each scenario", async () => {
		const limit = vi.fn();
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const calls: string[] = [];
		const stuck: TestReporter = {
			name: "stuck",
			onComplete: ({ scenario }) => {
				calls.push(scenario.name);
				return new Promise(() => {});
			},
		};
		const warnings: TestResult["warnings"] = [];
		const queue = new ReporterQueue([stuck], warnings);
		const { passed, error, ...result } = await run();
		for (const name of ["one", "two", "three"]) {
			queue.send("onComplete", { ...result, passed, error, scenario: { id: name, name } });
		}
		queue.settled().then(limit);

		await vi.advanceTimersByTimeAsync(9999);
		expect(limit).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(limit).toHaveBeenCalled();
		expect(calls).toEqual(["one", "two", "three"]);
		expect(warnings).toHaveLength(1);
	});

	it("T-RPT-02: has 10 s for an event", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		let isOver = false;
		const result = run({ name: "stuck", onComplete: () => new Promise(() => {}) });
		result.finally(() => {
			isOver = true;
		});

		await vi.advanceTimersByTimeAsync(9999);
		expect(isOver).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect((await result).warnings).toMatchObject([{ code: "WARN_REPORTER_FAILED" }]);
	});
});

describe("results", () => {
	it("T-49: JsonReporter prints the payloads, so it asks for them", () => {
		expect(new JsonReporter().needsPayloads).toBe(true);
		expect(new CompositeReporter([new SilentReporter(), new JsonReporter()]).needsPayloads).toBe(true);
	});

	it("T-RPT-03: JsonReporter writes every value as valid JSON", async () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		const circular: Record<string, unknown> = {};
		circular.self = circular;
		const values = [circular, 1n, new Error("e"), Buffer.from("ab"), new Map([["k", 1]]), undefined];
		const probe = new Probe("p");
		const result = await scenario({ name: "s", components: [probe] }).run(
			testCase("t", (test) => test.use(probe).run("work"))
		);
		result.metadata = { values };
		const reporters = [new JsonReporter(), new JsonReporter({ prettyPrint: false })];
		for (const reporter of reporters) reporter.onComplete(result);

		const [pretty, compact] = reporters.map((reporter) => JSON.parse(reporter.getOutput()));
		expect(compact).toEqual(pretty);
		expect(pretty.metadata.values).toEqual([
			{ self: "[Circular]" },
			"1n",
			{ __type: "Error", name: "Error", message: "e" },
			{ __type: "Buffer", length: 2, hex: "6162" },
			{ __type: "Map", entries: [["k", 1]] },
			null,
		]);
		expect(reporters[1].getOutput()).not.toContain("\n");
	});

	it("T-122: JsonReporter hides secrets in objects of a class, and does not change them", async () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		class Account {
			constructor(
				readonly user: string,
				readonly password: string | null
			) {}
			get address() {
				return `https://${this.user}:${this.password}@host`;
			}
		}
		class Order {
			readonly buyer = new Account("ann", "s3cret-1");
			readonly guest = new Account("guest", null);
			readonly url = "postgres://ann:s3cret-2@host/db";
			readonly tls = { cert: "public", key: "s3cret-3" };
			readonly token = { value: "s3cret-4" };
			readonly key = "order-1";
			get secret() {
				return "s3cret-5";
			}
		}
		class Session {
			toJSON() {
				return { id: 1, token: "s3cret-6" };
			}
		}
		class Strict {
			readonly name = "strict";
			constructor() {
				const get = () => {
					throw new Error("closed");
				};
				Object.defineProperty(this, "password", { enumerable: true, get });
			}
		}
		const message = {
			order: new Order(),
			list: [new Account("bob", "s3cret-7")],
			map: new Map([["a", new Account("cid", "s3cret-8")]]),
			session: new Session(),
			strict: new Strict(),
		};
		const expected = new Account("ann", "s3cret-9");
		const probe = new Probe("p");
		const result = await scenario({ name: "s", components: [probe] }).run(
			testCase("t", (test) => test.use(probe).run("work"))
		);
		const [step] = result.testCases[0].steps;
		step.metadata = { message };
		step.assertions = [{ passed: false, expected, actual: { password: "*** (other value)" } }];
		const json = new JsonReporter();
		json.onComplete(result);

		const text = json.getOutput();
		expect(text).not.toContain("s3cret");
		const printed = JSON.parse(text).testCases[0].steps[0];
		expect(printed.metadata.message).toEqual({
			order: {
				buyer: { user: "ann", password: "***" },
				guest: { user: "guest", password: null },
				url: "postgres://ann:***@host/db",
				tls: { cert: "public", key: "***" },
				token: "***",
				key: "order-1",
			},
			list: [{ user: "bob", password: "***" }],
			map: { __type: "Map", entries: [["a", { user: "cid", password: "***" }]] },
			session: { id: 1, token: "***" },
			strict: { name: "strict", password: "***" },
		});
		expect(printed.assertions[0]).toMatchObject({
			expected: { user: "ann", password: "***" },
			actual: { password: "*** (other value)" },
		});
		expect(message.order.buyer.password).toBe("s3cret-1");
	});

	it("T-RPT-03: JsonReporter writes what JSON does not know in every place", () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		const none = { toJSON: () => undefined };
		const values = [
			Symbol("s"),
			() => 1,
			function named() {},
			undefined,
			NaN,
			none,
			[none],
			{ toJSON: () => Symbol("j") },
		];
		const result: TestResult = {
			passed: true,
			duration: 0,
			startTime: 0,
			endTime: 0,
			testCases: [],
			passedTests: 0,
			failedTests: 0,
			totalTests: 0,
			warnings: [],
			metadata: { values, symbol: Symbol("x"), missing: undefined, none, map: new Map([[Symbol("k"), undefined]]) },
		};
		const reporter = new JsonReporter({ prettyPrint: false });
		reporter.onComplete(result);

		expect(JSON.parse(reporter.getOutput()).metadata).toEqual({
			values: ["Symbol(s)", "[Function]", "[Function: named]", null, null, null, [null], "Symbol(j)"],
			none: null,
			map: { __type: "Map", entries: [["Symbol(k)", null]] },
		});
	});

	it("T-RPT-04: a failed start is reported for every test case", async () => {
		const calls: string[] = [];
		const broken = new Probe("srv", { onStart: () => Promise.reject(new Error("no license")) });
		const names = ["a", "b", "c"];

		const result = await scenario({ name: "s", components: [broken] })
			.addReporter(reporterOf("r", (method, event) => void calls.push(`${method} ${Object(event).name}`)))
			.run(...names.map((name) => testCase(name, (test) => test.use(broken).run("work"))));

		expect(result).toMatchObject({ passed: false, totalTests: 3, failedTests: 3, passedTests: 0 });
		for (const entry of result.testCases) {
			expect(entry).toMatchObject({ status: "broken", failure: { code: "ERR_COMPONENT_START" } });
			expect(entry.error).toMatch(/^Probe "srv" could not start: no license\./);
		}
		expect(calls).toEqual([
			"onStart s",
			"onError TransportError",
			...names.flatMap((name) => [`onTestCaseStart ${name}`, `onTestCaseComplete ${name}`]),
			"onComplete s",
		]);
	});

	it("T-RPT-05: steps after a failure are skipped, those of after() have their own status", async () => {
		const probe = new Probe("p");
		const events: unknown[] = [];

		const result = await scenario({ name: "s", components: [probe] })
			.addReporter({ name: "r", onStepComplete: ({ stepNumber, status }) => void events.push([stepNumber, status]) })
			.run([
				testCase("t", (test) => {
					const steps = test.use(probe);
					steps.run("1");
					steps.run("2", fail);
					steps.run("3");
					steps.run("4");
				}),
				testCase("with after", (test) => test.use(probe).run("1", fail)).after((test) => {
					test.use(probe).run("2");
					test.use(probe).run("3", fail);
				}),
			]);

		const [plain, cleaned] = result.testCases;
		expect(plain).toMatchObject({ totalSteps: 4, passedSteps: 1, failedSteps: 1, skippedSteps: 2 });
		expect(plain.steps.map(({ status }) => status)).toEqual(["passed", "broken", "skipped", "skipped"]);
		expect(plain.steps.slice(2).map(({ duration }) => duration)).toEqual([0, 0]);
		expect(cleaned.steps.map(({ status }) => status)).toEqual(["broken", "passed", "broken"]);
		expect(result.summary).toMatchObject({ totalSteps: 7, failedSteps: 3, skippedSteps: 2 });
		expect(events).toEqual([
			[1, "passed"],
			[2, "broken"],
			[1, "broken"],
			[2, "passed"],
			[3, "broken"],
		]);
	});

	it("T-RPT-06: every event tells its scenario and test case", async () => {
		const probe = new Probe("p");
		const events: Array<{ method: string } & EventRef> = [];
		const create = () =>
			testCase("same", (test) => {
				test.use(probe).run("first", () => wait(10));
				test.use(probe).run("second", () => wait(10));
			});

		const result = await scenario({ name: "s", components: [probe] })
			.addReporter(reporterOf("r", (method, event) => void events.push({ method, ...(event as EventRef) })))
			.run(create(), create());

		const [{ scenario: first }] = events;
		expect(first).toEqual({ id: expect.stringMatching(/./), name: "s" });
		for (const event of events) expect(event.scenario).toEqual(first);
		for (const { testCaseId } of result.testCases) {
			const own = events.filter(({ testCase }) => testCase?.id === testCaseId);
			expect(own.map(({ method }) => method)).toEqual([
				"onTestCaseStart",
				...["onStepStart", "onStepComplete", "onStepStart", "onStepComplete"],
				"onTestCaseComplete",
			]);
			expect(own.every(({ testCase }) => testCase?.name === "same")).toBe(true);
		}
		expect(events).toHaveLength(2 + 2 * 6);
	});

	it.each([true, false])("T-RPT-07: ConsoleReporter tells what failed, verbose: %s", async (verbose) => {
		const lines: string[] = [];
		vi.spyOn(console, "log").mockImplementation((line) => void lines.push(line));
		vi.spyOn(console, "error").mockImplementation((line) => void lines.push(line));
		const probe = new Probe("api");
		const broken = new Probe("srv", { onStart: () => Promise.reject(new Error("no license")) });

		await scenario({ name: "console", components: [probe] })
			.addReporter(new ConsoleReporter({ verbose }))
			.run([
				testCase("fails", (test) => {
					test.use(probe).on("ping");
					test.use(probe).wait("pong", 20);
					test.use(probe).run("never run");
				}),
				testCase("empty", () => {}),
			]);
		await scenario({ name: "no start", components: [broken] })
			.addReporter(new ConsoleReporter({ verbose }))
			.run([testCase("a", () => {}), testCase("b", () => {})]);

		const text = stripVTControlCharacters(lines.join("\n"))
			.replaceAll(/\d+ ?ms\)/g, "<n>ms)")
			.replaceAll(/Duration: \d+/g, "Duration: <n>");
		expect(
			text.replaceAll(/reporter-contract\.test\.ts:\d+:\d+/g, "reporter-contract.test.ts:<line>")
		).toMatchSnapshot();
	});
});

describe("the list of reporters", () => {
	it("T-RPT-17: takes equal names, ignores unknown ones, and changes apply to the next run", async () => {
		const probe = new Probe("p");
		const [first, second, third] = [new SilentReporter(), new SilentReporter(), new SilentReporter()];
		const run = scenario({ name: "s", components: [probe] })
			.addReporter(first)
			.addReporter(second);
		const composite = new CompositeReporter([first]);

		composite.removeReporter("unknown");
		await run.run(testCase("t", (test) => test.use(probe).run("add", () => void run.addReporter(third))));
		expect([first, second, third].map((reporter) => reporter.getResults().length)).toEqual([1, 1, 0]);

		await run.addReporter(composite).run(testCase("t", (test) => test.use(probe).run("work")));
		expect([first, second, third].map((reporter) => reporter.getResults().length)).toEqual([3, 2, 1]);
	});

	it("CompositeReporter needs payloads when one of its reporters does", () => {
		expect(new CompositeReporter([{ name: "one" }]).needsPayloads).toBe(false);
		expect(new CompositeReporter([{ name: "one" }, { name: "two", needsPayloads: true }]).needsPayloads).toBe(true);
	});

	it("CompositeReporter calls all of its reporters, and tells which one failed", async () => {
		const last = new SilentReporter();
		const bad = { name: "bad", onComplete: () => Promise.reject(new Error("disk is full")) };

		const result = await scenario({ name: "s" })
			.addReporter(new CompositeReporter([bad, last]))
			.run();

		expect(last.getResults()).toHaveLength(1);
		expect(result.warnings.map(({ message }) => message)).toContain(
			'Reporter "composite" failed in onComplete(): "bad": disk is full. The result of the run is not affected.'
		);
	});
});
