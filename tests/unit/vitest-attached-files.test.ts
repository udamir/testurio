/**
 * What a try of a test does with the files of its result when Vitest does not take them.
 */

import path from "node:path";
import { type TestCaseResult, testCase } from "testurio";
import { afterEach, expect, it, vi } from "vitest";
import { TryReport } from "../../packages/vitest/src/try-report";

afterEach(() => vi.restoreAllMocks());

const result: TestCaseResult = {
	testCaseId: "1",
	name: "Pay",
	passed: true,
	status: "passed",
	startTime: 1,
	endTime: 2,
	duration: 1,
	steps: [],
	warnings: [],
	attachments: [{ name: "Log", contentType: "text/plain", path: path.resolve("temp/run.txt") }],
	totalSteps: 0,
	passedSteps: 0,
	failedSteps: 0,
	skippedSteps: 0,
};

it("T-12: prints the path of a file when the test has ended already, as after a failed expect.soft()", async (context) => {
	const printed = vi.spyOn(console, "warn").mockImplementation(() => {});
	// As Vitest does it: at the call, not with a promise
	const annotate = () => {
		throw new Error("Cannot annotate tests outside of the test run.");
	};
	const report = new TryReport({ task: context.task, annotate }, { shown: new Set(), places: [] });
	report.add(result);

	await report.end(
		testCase("Pay", () => {}),
		{ startTime: 1, errors: [] }
	);

	expect(printed.mock.calls).toEqual([[`Log: ${path.join("temp", "run.txt")}`]]);
});
