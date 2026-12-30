/**
 * Codes of modules, which have a slash, and the warning for a module that fails.
 */

import { JsonReporter, type TestCaseResult, type TestReporter, TestScenario, testCase, UsageError } from "testurio";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Box, type BoxOptions } from "../helpers/file-box";

afterEach(() => vi.restoreAllMocks());

describe("codes of modules", () => {
	it("T-14: a code with a slash is in the result and in the reports", async () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		const box = new Box("box");
		const json = new JsonReporter();
		const told: Array<string | undefined> = [];
		const recording: TestReporter = {
			name: "recording",
			onTestCaseComplete: ({ failure }) => void told.push(failure?.code),
		};
		const run = new TestScenario({ name: "s", components: [box] });
		run.addReporter(recording).addReporter(json);

		const result = await run.run(
			testCase("one", (test) => {
				test.use(box).run("breaks", () => {
					throw new UsageError("The shell is stuck.", { code: "box/STUCK" });
				});
			})
		);

		expect(result.testCases[0].failure?.code).toBe("box/STUCK");
		expect(told).toEqual(["box/STUCK"]);
		expect(json.getOutput()).toContain('"code": "box/STUCK"');
	});
});

describe("a module that fails", () => {
	const noCopy = () => {
		throw new Error("no copy.");
	};

	async function run(options: BoxOptions, failOnWarnings: boolean): Promise<{ box: Box; one: TestCaseResult }> {
		const box = new Box("box", options);
		const scenario = new TestScenario({ name: "s", components: [box], failOnWarnings });
		const result = await scenario.run(
			testCase("one", (test) => {
				test.use(box).run("works");
			})
		);
		return { box, one: result.testCases[0] };
	}

	it.each([
		false,
		true,
	])("T-14: an error of stepsEnded() is WARN_MODULE_FAILED with one full stop (failOnWarnings: %s)", async (failOnWarnings) => {
		const { one } = await run({ onStepsEnded: noCopy }, failOnWarnings);

		expect(one.warnings.map(({ code, message }) => ({ code, message }))).toEqual([
			{ code: "WARN_MODULE_FAILED", message: 'Box "box" failed in stepsEnded(): no copy.' },
		]);
		expect(one.passed).toBe(!failOnWarnings);
	});

	it("T-14: an error of testCaseFailed() is a warning, and the failure of the test stays the error", async () => {
		const box = new Box("box", { onTestCaseFailed: noCopy });
		const scenario = new TestScenario({ name: "s", components: [box], failOnWarnings: true });

		const result = await scenario.run(
			testCase("one", (test) => {
				test.use(box).run("breaks", () => {
					throw new Error("stuck");
				});
			})
		);

		const [one] = result.testCases;
		expect(one.error).toMatch(/^stuck/);
		expect(one.warnings.map(({ message }) => message)).toEqual(['Box "box" failed in testCaseFailed(): no copy.']);
	});

	it("T-14: with failOnWarnings its text is the whole error, and says nothing about the result", async () => {
		const { box, one } = await run({ onStepsEnded: noCopy }, true);

		expect(one.status).toBe("failed");
		expect(one.error?.trim()).toBe('Box "box" failed in stepsEnded(): no copy.');
		// Too late to take a picture of anything
		expect(box.log).not.toContain("testCaseFailed");
	});
});
