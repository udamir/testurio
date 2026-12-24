/**
 * Wrong use of scenario(), testCase() and run() ends in an error that says what to change.
 */

import { DataSource, Publisher, SilentReporter, scenario, TestCase, testCase, type UsageError } from "testurio";
import { describe, expect, it } from "vitest";
import { errorOf } from "../helpers/clean-end";
import { Probe } from "../helpers/probe-component";
import { createFakeAdapter } from "../mocks/fakeDSAdapter";
import { createFakeMQAdapter } from "../mocks/fakeMQAdapter";

/** Call a function as JavaScript does, without its types */
function callUntyped(fn: (...args: never[]) => unknown, ...args: unknown[]): unknown {
	return Reflect.apply(fn, undefined, args);
}

function callMethod(target: object, method: string, ...args: unknown[]): unknown {
	return Reflect.apply(Reflect.get(target, method), target, args);
}

function thrownBy(call: () => unknown): Pick<UsageError, "code" | "details" | "message"> {
	try {
		call();
	} catch (error) {
		if (error instanceof Error && "code" in error) return error as UsageError;
		throw error;
	}
	throw new Error("Nothing was thrown");
}

const newScenario = (config?: unknown) => thrownBy(() => callUntyped(scenario, config));
const newTestCase = (...args: unknown[]) => thrownBy(() => callUntyped(testCase, ...args));

describe("scenario()", () => {
	it("T-USE-01: needs an object with a name", () => {
		const errors = [undefined, null, "a", {}, { name: "" }].map(newScenario);

		expect(errors.map(({ code }) => code)).toEqual(Array(5).fill("ERR_INVALID_OPTION"));
		expect(errors.slice(3).map(({ details }) => details.path)).toEqual(["name", "name"]);
	});

	it("T-USE-02: takes components only, and names the wrong entry", () => {
		const wrong = [null, {}, [undefined], [[new Probe("p")]], ["server"], [Probe], [createFakeAdapter()]];
		const errors = wrong.map((components) => newScenario({ name: "s", components }));

		expect(() => scenario({ name: "s", components: undefined })).not.toThrow();
		expect(errors.map(({ code }) => code)).toEqual(Array(7).fill("ERR_INVALID_OPTION"));
		expect(errors.map(({ details }) => details.path)).toEqual([
			...Array(2).fill("components"),
			...Array(5).fill("components[0]"),
		]);
		expect(errors[6].message).toContain("wrap the adapter in a component");
	});

	it("T-USE-03: takes each name and each object once", () => {
		const probe = new Probe("p");

		expect(newScenario({ name: "s", components: [probe, new Probe("p")] }).code).toBe("ERR_DUPLICATE_COMPONENT");
		expect(newScenario({ name: "s", components: [probe, probe] }).code).toBe("ERR_DUPLICATE_COMPONENT");
	});

	it("T-USE-04: takes milliseconds from 0 for its limits", () => {
		for (const option of ["timeout", "stopTimeout"]) {
			for (const value of [Number.NaN, -1, Number.POSITIVE_INFINITY, "100", null, 2 ** 31]) {
				const error = newScenario({ name: "s", [option]: value });
				expect(error).toMatchObject({ code: "ERR_INVALID_OPTION", details: { path: option } });
				expect(error.message).toContain("a number of milliseconds from 0 to 2147483647");
			}
		}
	});

	it("T-USE-05: names an unknown option and what to use", () => {
		const recording = newScenario({ name: "s", recording: true });
		const typo = newScenario({ name: "s", tiemout: 5 });

		expect(recording).toMatchObject({ code: "ERR_INVALID_OPTION", details: { path: "recording" } });
		expect(recording.message).toContain("steps[].metadata in a reporter");
		expect(typo).toMatchObject({ code: "ERR_INVALID_OPTION", details: { path: "tiemout" } });
		expect(typo.message).toContain('did you mean "timeout"?');
	});
});

describe("run()", () => {
	it("T-USE-06: without test cases gives a warning", async () => {
		const run = scenario({ name: "s" });
		for (const result of [await run.run(), await run.run([])]) {
			expect(result).toMatchObject({ passed: true, totalTests: 0, warnings: [{ code: "WARN_NO_STEPS" }] });
		}

		const strict = await scenario({ name: "s", failOnWarnings: true }).run();

		expect(strict.passed).toBe(false);
		expect(strict.error).toBe('run() of scenario "s" has no test cases, nothing was tested.');
	});

	it("T-USE-07: rejects what is no test case before anything starts", async () => {
		const probe = new Probe("p");
		const run = scenario({ name: "s", components: [probe] });
		const a = testCase("a", (test) => test.use(probe).run("work"));
		const wrong: Array<[string, unknown[]]> = [
			["testCases[0]", [undefined]],
			["testCases[0]", [() => {}]],
			["testCases[0][1]", [[a, undefined]]],
			["testCases[0][0]", [[[a]]]],
			["testCases[0]", ["a"]],
			["testCases[1]", [a, null]],
		];

		for (const [argument, args] of wrong) {
			await expect(callMethod(run, "run", ...args)).rejects.toMatchObject({
				code: "ERR_INVALID_ARGUMENT",
				details: { argument },
			});
		}
		expect(probe.log).toEqual([]);
	});

	it("T-USE-13: warns about test cases with one name", async () => {
		const probe = new Probe("p");
		const create = () => testCase("a", (test) => test.use(probe).run("work"));

		const result = await scenario({ name: "s", components: [probe] }).run([create(), create()]);

		expect(result).toMatchObject({
			passed: true,
			totalTests: 2,
			warnings: [{ code: "WARN_DUPLICATE_TEST_NAME", details: { testCase: "a", count: 2 } }],
		});
	});
});

describe("functions with steps", () => {
	it("T-USE-14: may not be async", () => {
		const declare = async () => {};
		const test = testCase("x", () => {});
		const run = scenario({ name: "s" });
		const errors = [
			newTestCase("x", declare),
			thrownBy(() => test.before(declare)),
			thrownBy(() => test.after(declare)),
			thrownBy(() => run.init(declare)),
			thrownBy(() => run.stop(declare)),
		];

		expect(errors.map(({ code }) => code)).toEqual(Array(5).fill("ERR_ASYNC_BUILDER"));
		expect(errors.map(({ details }) => details.method)).toEqual(["testCase", "before", "after", "init", "stop"]);
	});

	it("T-USE-16: testCase() needs a name and a function", () => {
		const errors = [
			newTestCase(),
			newTestCase("x"),
			newTestCase("x", "y"),
			newTestCase("", () => {}),
			newTestCase(5, () => {}),
		];

		expect(errors.map(({ code }) => code)).toEqual(Array(5).fill("ERR_INVALID_ARGUMENT"));
		expect(errors.map(({ details }) => details.argument)).toEqual(["name", "builder", "builder", "name", "name"]);
	});

	it("T-USE-17: a test case without steps passes with a warning", async () => {
		const result = await scenario({ name: "s" }).run(
			testCase("empty", () => {}),
			testCase("use only", (test) => {
				test.use(new Probe("p"));
			})
		);

		expect(result.passed).toBe(true);
		expect(result.testCases.map(({ warnings }) => warnings.map(({ message }) => message))).toEqual([
			['Test case "empty" has no steps, nothing was tested.'],
			['Test case "use only" has no steps, nothing was tested.'],
		]);
	});

	it("T-USE-20: add up when given twice", async () => {
		const probe = new Probe("p");
		const step = (name: string) => (test: Parameters<Parameters<typeof testCase>[1]>[0]) => test.use(probe).run(name);

		const result = await scenario({ name: "s", components: [probe] })
			.init(step("init 1"))
			.init(step("init 2"))
			.stop(step("stop 1"))
			.stop(step("stop 2"))
			.run(
				testCase("t", step("test"))
					.before(step("before 1"))
					.before(step("before 2"))
					.after(step("after 1"))
					.after(step("after 2"))
			);

		expect(result.passed).toBe(true);
		expect(probe.log).toEqual([
			"p started",
			...["init 1", "init 2", "before 1", "before 2", "test", "after 1", "after 2", "stop 1", "stop 2"],
			"p stopped",
		]);
	});

	it("T-USE-22: use() takes one component for each name", async () => {
		const listed = new Probe("srv");
		const errorFor = async (value: unknown) => {
			const result = await scenario({ name: "s", components: [listed] }).run(
				testCase("t", (test) => void callMethod(test, "use", value))
			);
			return result.testCases[0].failure?.code;
		};

		expect(await errorFor(undefined)).toBe("ERR_INVALID_ARGUMENT");
		expect(await errorFor("srv")).toBe("ERR_INVALID_ARGUMENT");
		expect(await errorFor(createFakeAdapter())).toBe("ERR_INVALID_ARGUMENT");
		expect(await errorFor(new Probe("srv"))).toBe("ERR_DUPLICATE_COMPONENT");
		expect(await errorFor(new DataSource("db", { adapter: createFakeAdapter() }))).toBeUndefined();
	});
});

describe("settings of a test case", () => {
	it("T-USE-23: check their values", () => {
		const test = testCase("t", () => {});
		const wrong: Array<[string, unknown[]]> = [
			["tags", [["a"]]],
			["severity", ["high"]],
			["issue", [undefined]],
			["label", ["a"]],
		];
		const errors = wrong.map(([method, args]) => thrownBy(() => callMethod(test, method, ...args)));

		expect(errors.map(({ code }) => code)).toEqual(Array(4).fill("ERR_INVALID_ARGUMENT"));
		expect(errors[0].message).toContain('tags() of test case "t": argument "value" must be a text');
		expect(errors[1].message).toContain('one of "blocker", "critical", "normal", "minor", "trivial", received "high"');
		expect(newTestCase("t", () => {}, { severity: "high" }).details.argument).toBe("metadata.severity");
		expect(newTestCase("t", () => {}, { tags: "a" }).details.argument).toBe("metadata.tags");
		expect(test.getMetadata()).toEqual({});
	});

	it("T-USE-24: addReporter() needs a reporter object, onComplete is optional", async () => {
		const run = scenario({ name: "s" });
		const errors = [undefined, {}, SilentReporter].map((value) =>
			thrownBy(() => callMethod(run, "addReporter", value))
		);

		expect(errors.map(({ code }) => code)).toEqual(Array(3).fill("ERR_INVALID_ARGUMENT"));
		const result = await run
			.addReporter({ name: "r" })
			.run(testCase("t", (test) => test.use(new Publisher("p", { adapter: createFakeMQAdapter() })).publish("a", 1)));
		expect(result.passed, errorOf(result)).toBe(true);
		expect(result.warnings).toEqual([]);
	});
});

it("a TestCase made by its class is checked in the same way", () => {
	expect(thrownBy(() => Reflect.construct(TestCase, ["x"])).code).toBe("ERR_INVALID_ARGUMENT");
});
