/**
 * Test Reporter
 *
 * Interface and implementations for reporting test results.
 */

import { styleText } from "node:util";
import { safeStringify } from "../components/base/expect/safe-stringify";
import type { TestWarning } from "../errors/create-error";
import { isOpenSecret, redactText } from "../errors/redact";
import { checkReporter } from "../execution/argument-checks";
import type { TestCaseResult, TestResult, TestStepResult, TestStepStart } from "../execution/execution.types";
import { toError } from "../utils";

/** Id and name of a scenario; the id is the same in all of its runs, with `file` also in every run of the tests */
export interface ScenarioRef {
	id: string;
	name: string;
	/**
	 * The test file, for example `tests/users.test.ts`, with the name of its project before it when it has one:
	 * `api: tests/users.test.ts`. The same on every computer. Only with `TesturioReporter` of `@testurio/vitest`.
	 */
	file?: string;
}

/** Id and name of a test case; every execution has its own id */
export interface TestCaseRef {
	id: string;
	name: string;
}

/** Id of a test case that has the same key in every run: only `TesturioReporter` of `@testurio/vitest` knows one */
export function executionId(key: string, startTime: number): string {
	return `${key}@${startTime}`;
}

/** The key in an id of executionId() */
export function keyOfExecution(id: string): string {
	return id.replace(/@\d+$/, "");
}

/** Tells to what an event belongs: test cases may run at the same time */
export interface EventRef {
	scenario: ScenarioRef;
	testCase?: TestCaseRef;
}

export interface TestCaseEventRef extends EventRef {
	testCase: TestCaseRef;
}

/**
 * Test Reporter Interface
 *
 * A reporter gets its events one after another: the next one comes when the returned promise has settled.
 * An error, or an event that takes longer than 10 s, gives a warning in the result and changes nothing else.
 */
export interface TestReporter {
	/** Reporter name */
	readonly name: string;

	/** Whether it reads the payloads in `metadata` of the steps. Default false */
	readonly needsPayloads?: boolean;

	/** Called when test execution starts */
	onStart?(event: { name?: string; startTime: number } & EventRef): void | Promise<void>;

	/** Called when a test case starts */
	onTestCaseStart?(event: { name: string } & TestCaseEventRef): void | Promise<void>;

	/** Called when a test step starts */
	onStepStart?(step: TestStepStart & TestCaseEventRef): void | Promise<void>;

	/** Called when a test step completes, not for skipped steps */
	onStepComplete?(step: TestStepResult & TestCaseEventRef): void | Promise<void>;

	/** Called when a test case completes */
	onTestCaseComplete?(result: TestCaseResult & TestCaseEventRef): void | Promise<void>;

	/** Called when test execution completes */
	onComplete?(result: TestResult & EventRef): void | Promise<void>;

	/**
	 * Called for each error outside of the test cases: start, init(), stop() and the stop of components.
	 * With @testurio/vitest also for errors of a test file that belong to no scenario.
	 */
	onError?(error: Error, ref: EventRef): void | Promise<void>;
}

const LABELS = { passed: "✅ {name} - PASSED", failed: "❌ {name} - FAILED", broken: "💥 {name} - BROKEN" };

function indent(text: string, spaces: number): string {
	return text.replaceAll(/^(?=.)/gm, " ".repeat(spaces));
}

/** Step 2 waitEvent "pong" on "client" */
function describeStep({ stepNumber, type, messageType, description, componentName }: TestStepResult): string {
	const subject = messageType ?? (description === type ? undefined : description);
	return `Step ${stepNumber} ${type}${subject ? ` "${subject}"` : ""}${componentName ? ` on "${componentName}"` : ""}`;
}

function printWarnings(warnings: readonly TestWarning[] | undefined, spaces: number): void {
	for (const { message } of warnings ?? []) console.log(indent(`⚠️  ${message}`, spaces));
}

/**
 * Console Reporter
 *
 * Outputs test results to console with formatting.
 */
export class ConsoleReporter implements TestReporter {
	readonly name = "console";
	private verbose: boolean;
	/** Text of the error that kept the test cases from running */
	private lastError?: string;

	constructor(options?: { verbose?: boolean }) {
		this.verbose = options?.verbose ?? false;
	}

	onStart(result: { name?: string; startTime: number }): void {
		this.lastError = undefined;
		console.log(`\n${"=".repeat(60)}`);
		console.log(`🧪 Test Scenario: ${result.name || "Unnamed"}`);
		console.log(`${"=".repeat(60)}\n`);
	}

	onTestCaseStart(testCase: { name: string }): void {
		if (this.verbose) {
			console.log(`  📋 ${testCase.name}`);
		}
	}

	onStepComplete(step: TestStepResult): void {
		if (this.verbose) {
			const icon = step.passed ? styleText("green", "✓") : styleText("red", "✗");
			console.log(`    ${icon} ${step.description} (${step.duration}ms)`);
		}
	}

	onTestCaseComplete(result: TestCaseResult): void {
		const label = LABELS[result.passed ? "passed" : (result.status ?? "failed")].replace("{name}", () => result.name);
		console.log(`${label} (${result.duration}ms)`);

		const failedStep = result.steps.find((step) => step.error !== undefined);
		if (failedStep) console.log(`   ${describeStep(failedStep)}`);
		if (!result.passed && result.error) {
			// The same one for every test case after a failed start
			const isKnown = this.lastError !== undefined && result.error.includes(this.lastError);
			console.log(isKnown ? "   Not run, see the error above" : `   Error: ${indent(result.error, 3).trimStart()}`);
		}
		if (!result.passed && result.skippedSteps) console.log(`   Skipped steps: ${result.skippedSteps}`);
		printWarnings(result.warnings, 3);
	}

	onComplete(result: TestResult): void {
		console.log(`\n${"-".repeat(60)}`);
		console.log("📊 Summary");
		console.log("-".repeat(60));

		console.log(`Total:    ${result.totalTests} test(s)`);
		console.log(`Passed:   ${result.passedTests}`);
		console.log(`Failed:   ${result.failedTests}`);
		console.log(`Duration: ${result.duration}ms`);

		if (result.summary) {
			console.log(`Steps:    ${result.summary.totalSteps}`);
			console.log(`Pass Rate: ${(result.summary.passRate * 100).toFixed(1)}%`);
		}
		printWarnings(result.warnings, 0);

		console.log("-".repeat(60));

		if (result.passed) {
			console.log("\n✅ All tests passed!\n");
		} else {
			console.log(result.failedTests > 0 ? "\n❌ Some tests failed.\n" : "\n❌ The run failed.\n");
		}
	}

	onError(error: Error): void {
		this.lastError = error.message;
		console.error(`\n❌ Error: ${error.message}\n`);
	}
}

/**
 * JSON Reporter
 *
 * Outputs test results as JSON, without secrets. Values that JSON does not know are written as text.
 */
export class JsonReporter implements TestReporter {
	readonly name = "json";
	readonly needsPayloads = true;
	private output: string[] = [];
	private prettyPrint: boolean;

	constructor(options?: { prettyPrint?: boolean }) {
		this.prettyPrint = options?.prettyPrint ?? true;
	}

	onComplete(result: TestResult): void {
		const pretty = safeStringify(result, {
			maxBytes: Number.POSITIVE_INFINITY,
			hide: isOpenSecret,
			redact: redactText,
		});
		const json = this.prettyPrint ? pretty : JSON.stringify(JSON.parse(pretty));
		this.output.push(json);
		console.log(json);
	}

	/**
	 * Get the JSON output
	 */
	getOutput(): string {
		return this.output.join("\n");
	}
}

/**
 * Silent Reporter
 *
 * Does not output anything (useful for testing).
 */
export class SilentReporter implements TestReporter {
	readonly name = "silent";
	private results: TestResult[] = [];

	onComplete(result: TestResult): void {
		this.results.push(result);
	}

	/**
	 * Get collected results
	 */
	getResults(): TestResult[] {
		return this.results;
	}

	/**
	 * Get last result
	 */
	getLastResult(): TestResult | undefined {
		return this.results[this.results.length - 1];
	}
}

/**
 * Composite Reporter
 *
 * Combines multiple reporters. Each gets every event, also when another one fails.
 */
export class CompositeReporter implements TestReporter {
	readonly name = "composite";
	private reporters: TestReporter[];

	constructor(reporters: TestReporter[]) {
		this.reporters = reporters;
	}

	/** True when one of them reads the payloads */
	get needsPayloads(): boolean {
		return this.reporters.some(({ needsPayloads }) => needsPayloads);
	}

	onStart(event: Parameters<NonNullable<TestReporter["onStart"]>>[0]): Promise<void> {
		return this.callAll((reporter) => reporter.onStart?.(event));
	}

	onTestCaseStart(event: Parameters<NonNullable<TestReporter["onTestCaseStart"]>>[0]): Promise<void> {
		return this.callAll((reporter) => reporter.onTestCaseStart?.(event));
	}

	onStepStart(step: TestStepStart & TestCaseEventRef): Promise<void> {
		return this.callAll((reporter) => reporter.onStepStart?.(step));
	}

	onStepComplete(step: TestStepResult & TestCaseEventRef): Promise<void> {
		return this.callAll((reporter) => reporter.onStepComplete?.(step));
	}

	onTestCaseComplete(result: TestCaseResult & TestCaseEventRef): Promise<void> {
		return this.callAll((reporter) => reporter.onTestCaseComplete?.(result));
	}

	onComplete(result: TestResult & EventRef): Promise<void> {
		return this.callAll((reporter) => reporter.onComplete?.(result));
	}

	onError(error: Error, ref: EventRef): Promise<void> {
		return this.callAll((reporter) => reporter.onError?.(error, ref));
	}

	/**
	 * Add a reporter
	 */
	addReporter(reporter: TestReporter): void {
		checkReporter({ method: "addReporter", owner: "CompositeReporter" }, reporter);
		this.reporters.push(reporter);
	}

	/**
	 * Remove a reporter by name
	 */
	removeReporter(name: string): void {
		this.reporters = this.reporters.filter((r) => r.name !== name);
	}

	/** Rejects with the errors of all reporters when they have finished */
	private async callAll(call: (reporter: TestReporter) => void | Promise<void>): Promise<void> {
		const outcomes = await Promise.allSettled(this.reporters.map(async (reporter) => call(reporter)));
		const failed = outcomes.flatMap((outcome, index) =>
			outcome.status === "rejected" ? [{ name: this.reporters[index].name, error: toError(outcome.reason) }] : []
		);
		if (failed.length === 0) return;
		const reasons = failed.map(({ name, error }) => `"${name}": ${error.message}`);
		throw new Error(reasons.join("; "), { cause: failed[0].error });
	}
}
