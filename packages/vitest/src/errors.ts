/**
 * Errors of this package. Core knows only their codes, because their texts are about Vitest.
 */

import { UsageError } from "testurio";
import { type ErrorDetails, renderText, type VitestErrorCode } from "testurio/internal";

export const VITEST_ERRORS = {
	ERR_LATE_TEST: [
		'{method}("{name}") was called after its file was loaded, so it cannot run.',
		"  Fix: call it directly in the file or in a describe(), and await what comes before it.",
	],
	ERR_TEST_OUTSIDE_SCENARIO: [
		'{method}("{name}") is outside of {suite}, where its scenarioTest() was called.',
		"  Fix: move the test there, or call scenarioTest() in this describe().",
	],
	ERR_SCENARIO_SUITE: [
		'Scenario "{scenario}" is in the same describe() as scenario "{otherScenario}".',
		"  Fix: give each its own describe().",
	],
	ERR_NESTED_DESCRIBE: ['"{name}" is inside of test.describe("{outer}").', "  Fix: put it beside it."],
	ERR_VITEST_VERSION: [
		"@testurio/vitest needs Vitest 5.1.1 or later of version 5, found {found}.",
		"  Fix: pnpm add -D vitest@5",
	],
	ERR_KEPT_ISOLATED: [
		'{componentType} "{component}" has lifetime "run", but each test file runs in its own process, so it would start again for each file.',
		'  Fix: add these lines to "test" in vitest.config.ts, or use lifetime: "file".',
		"    fileParallelism: false,",
		"    isolate: false,",
		"    {pool}",
	],
	ERR_KEPT_PARALLEL: [
		'{componentType} "{component}" has lifetime "run", but test files run at the same time, each in its own process.',
		'  Fix: add these lines to "test" in vitest.config.ts, or use lifetime: "file".',
		"    fileParallelism: false,",
		"    isolate: false,",
		"    {pool}",
	],
	ERR_KEPT_PROCESSES: [
		'{componentType} "{component}" has lifetime "run", but the test files of this run need more than one process: they are in several projects with `isolate: false`, or have different environments.',
		'  Fix: put the files that use it in one project with one environment, or use lifetime: "file".',
	],
} as const satisfies Record<VitestErrorCode, readonly string[]>;

export function vitestError(code: VitestErrorCode, details: ErrorDetails): UsageError {
	return new UsageError(renderText(VITEST_ERRORS[code], details), { code, details });
}

/** Call `work`. The stack of what it throws starts at the caller of `callee`: at the line of the user. */
export function blameCaller<T>(callee: (...args: never) => unknown, work: () => T): T {
	try {
		return work();
	} catch (error) {
		if (error instanceof Error) Error.captureStackTrace(error, callee);
		throw error;
	}
}

/** The line of a stack for the place that called `callee` */
export function callerOf(callee: (...args: never) => unknown): string | undefined {
	const stub: { stack?: string } = {};
	Error.captureStackTrace(stub, callee);
	return stub.stack?.split("\n").find((line) => /^\s+at /.test(line));
}
