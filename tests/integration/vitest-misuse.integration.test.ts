/**
 * Wrong use of @testurio/vitest: the text of the error, the line of the user and the exit code.
 */

import { describe, expect, it } from "vitest";
import { firstPlace, runVitest } from "../helpers/run-vitest";

/** One run for each, because the output holds the errors of all files of a run */
const misuse = (name: string) => runVitest([`misuse/${name}.test.ts`]);

describe("Wrong use", { timeout: 60_000 }, () => {
	it("T-31: an async function fails only its test", async () => {
		const run = await misuse("async");
		expect(run.exitCode).toBe(1);
		expect(run.named("passed")).toEqual(["Users > Good"]);
		for (const [name, line] of Object.entries({ Async: 9, Promise: 11 })) {
			const [error] = run.tests.get(`Users > ${name}`)?.errors ?? [];
			expect(error).toContain(`UsageError: The function given to testCase("${name}") returned a promise.`);
			expect(firstPlace(error)).toBe(`async.test.ts:${line}`);
		}
	});

	it("T-32, T-37: calls during the run fail the scenario, also when the error is caught", async () => {
		const run = await misuse("late");
		expect(run.exitCode).toBe(1);
		expect(run.named("passed")).toEqual(["Good", "catches the error"]);
		expect(run.named("failed")).toEqual(["does not catch it"]);
		expect(run.output).toContain('test("Too late") was called after its file was loaded');
		expect(run.output).toContain('test.describe("Late group") was called after its file was loaded');
		expect(run.output).toContain("late.test.ts:11:3");
		expect(run.tests.get("does not catch it")?.errors[0]).toContain(
			"scenarioTest() was called after its file was loaded"
		);
	});

	it.each([
		["late-promise", 'test("Too late") was called after its file was loaded', "late-promise.test.ts:10:33"],
		["lost", 'test("Lost") was called after its file was loaded', ""],
	])("T-32: a call that nobody waits for: %s", async (name, text, place) => {
		const run = await misuse(name);
		expect(run.exitCode).toBe(1);
		expect(run.output).toContain(text);
		expect(run.output).toContain(place);
	});

	it.each([
		// T-33
		["outside", 'test("Get user") is outside of describe("Users"), where its scenarioTest() was called.', 12],
		["outside-group", 'test.describe("Checkout") is outside of describe("Users")', 12],
		// T-34
		["two", 'Scenario "Orders" is in the same describe() as scenario "Users".', 8],
		["two-file", 'Scenario "Orders" is in the same describe() as scenario "misuse/two-file.test.ts".', 6],
		["inside", 'Scenario "Card" is in the same describe() as scenario "Checkout".', 6],
		// T-35
		["nested", '"Card" is inside of test.describe("Checkout").', 9],
		["plain-inside", '"Card" is inside of test.describe("Checkout").', 8],
		["group-async", 'The function given to test.describe("Checkout") returned a promise.', 7],
		["group-promise", 'The function given to test.describe("Checkout") returned a promise.', 7],
		["group-function", 'test.describe() of "Checkout": argument "declare" must be a function that calls test()', 7],
		// T-36
		["group-options", 'Invalid option "stopOnFailure" for test.describe("Checkout")', 7],
		["group-unknown", 'Fix: did you mean "stopOnFailure"?', 7],
		["flat", "Fix: put the test cases that belong together in a list of their own: [[a, b]].", 6],
		["parallel-option", "Fix: use describe.concurrent() around the scenario.", 5],
		["stop-on-failure", "Fix: use test.describe(name, { stopOnFailure: true }, ...).", 5],
		["misspelled", 'Fix: did you mean "components"?', 5],
		["concurrent-type", 'Invalid option "concurrent" for scenarioTest(): expected true or false, received "yes".', 5],
		["wrong-component", 'Invalid option "components[0]" for scenarioTest(): expected a component', 4],
		// T-37
		["no-name", 'testCase(): argument "name" must be a text that is not empty', 5],
		["no-config", 'Invalid option "options" for scenarioTest(): expected an object, received undefined.', 4],
		// scenarioTests()
		["no-list", 'argument "testCases" must be a list of test cases', 6],
		["empty-group", 'argument "testCases[1]" must be a list with at least one test case', 5],
		["no-test-case", 'argument "testCases[0]" must be a test case made by testCase(), received a function.', 6],
		["no-scenario", 'argument "scenario" must be a scenario made by scenario()', 5],
		["old-scenario", "Fix: install testurio 0.10 or later.", 8],
	])("T-33, T-34, T-35, T-36, T-37: %s", async (name, text, line) => {
		const run = await misuse(name);
		expect(run.exitCode).toBe(1);
		expect(run.output).toContain(text);
		expect(run.output).toMatch(/^UsageError: /m);
		// The first place that Vitest shows
		expect(/❯ (\S+?:\d+):\d+/.exec(run.output)?.[1]).toBe(`misuse/${name}.test.ts:${line}`);
		expect(run.output).not.toContain("Error: swallowed on purpose");
		expect(run.events).toEqual([]);
	});

	it("T-34: a second file in the same process may have a scenario too", async () => {
		const run = await runVitest(["kept/file-level.test.ts", "basic.test.ts", "--no-isolate", "--no-file-parallelism"]);
		expect(run.exitCode).toBe(0);
		expect(run.pids.size).toBe(1);
	});

	it("T-34: one scenario in two describe() that run at the same time", async () => {
		const run = await runVitest(["shared-scenario.test.ts"]);
		expect(run.exitCode).toBe(1);
		expect(run.named("passed")).toHaveLength(1);
		const [error] = run.tests.get(run.named("failed")[0])?.errors ?? [];
		expect(error).toContain('UsageError: Scenario "Shared" is already running.\n  Fix: do not run describe() blocks');
		expect(firstPlace(error)).toMatch(/^shared-scenario\.test\.ts:1[14]$/);
	});

	it("T-37: a scenario without a test is the error of Vitest", async () => {
		const run = await misuse("no-test");
		expect(run.exitCode).toBe(1);
		expect(run.output).toContain("No test suite found in file");
	});
});
