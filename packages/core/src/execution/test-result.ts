/**
 * The result of a scenario from those of its test cases.
 */

import type { TestCaseResult, TestResult } from "./execution.types";

/** What is known of a run beside the counts. `error` is about what is outside of the test cases. */
export type ScenarioOutcome = Pick<TestResult, "startTime" | "endTime" | "testCases" | "warnings"> &
	Partial<Pick<TestResult, "name" | "error" | "stackTrace">>;

export function composeResult(outcome: ScenarioOutcome): TestResult {
	const { name, startTime, endTime, testCases, warnings, error, stackTrace } = outcome;
	const duration = endTime - startTime;
	const passedTests = testCases.filter(({ passed }) => passed).length;
	const failedTests = testCases.length - passedTests;
	const sum = (count: (result: TestCaseResult) => number) =>
		testCases.reduce((total, result) => total + count(result), 0);

	return {
		name,
		passed: failedTests === 0 && error === undefined,
		duration,
		startTime,
		endTime,
		testCases,
		passedTests,
		failedTests,
		totalTests: testCases.length,
		warnings,
		error,
		stackTrace,
		summary: {
			totalTestCases: testCases.length,
			passedTestCases: passedTests,
			failedTestCases: failedTests,
			totalSteps: sum(({ totalSteps }) => totalSteps),
			passedSteps: sum(({ passedSteps }) => passedSteps),
			failedSteps: sum(({ failedSteps }) => failedSteps),
			skippedSteps: sum(({ skippedSteps }) => skippedSteps),
			totalDuration: duration,
			averageDuration: testCases.length > 0 ? Math.round(duration / testCases.length) : 0,
			passRate: testCases.length > 0 ? passedTests / testCases.length : 0,
		},
	};
}
