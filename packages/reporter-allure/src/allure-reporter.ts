/**
 * Allure Reporter
 *
 * Converts Testurio test results to Allure format.
 * Implements the TestReporter interface from Testurio core.
 */

import type { FixtureResult } from "allure-js-commons";
import type { EventRef, TestCaseResult, TestReporter, TestResult } from "testurio";
import {
	checkOptions,
	invalidOption,
	isObject,
	keyOfExecution,
	type OptionCheck,
	type OptionRules,
	redactValue,
} from "testurio/internal";
import { convertFailedRun, convertStopError, convertTestCase, convertToContainer } from "./result-converter";
import type { AllureReporterOptions } from "./types";
import { FileSystemWriter } from "./writers/file-writer";
import type { AllureWriter } from "./writers/writer";

/** What is known about one run of a scenario */
interface RunState {
	/** The results that are written, for the container */
	testCaseUuids: string[];
	/** How many test cases with a name have started */
	counts: Map<string, number>;
	/** Number among the test cases with the same name, by the id of the test case */
	indexes: Map<string, number>;
	/** What failed after the test cases */
	afters: FixtureResult[];
}

const text: OptionCheck = (owner, path, value) => {
	if (typeof value !== "string" || value === "") throw invalidOption(owner, path, "a text", value);
};

const urlPattern: OptionCheck = (owner, path, value) => {
	if (typeof value !== "string" || !value.includes("{id}")) throw invalidOption(owner, path, "a URL with {id}", value);
};

const OPTION_RULES: OptionRules = {
	resultsDir: text,
	environmentInfo: (owner, path, value) => {
		if (!isObject(value)) throw invalidOption(owner, path, "an object of texts", value);
	},
	labels: (owner, path, value) => {
		if (!Array.isArray(value)) throw invalidOption(owner, path, "a list of { name, value }", value);
	},
	tmsUrlPattern: urlPattern,
	issueUrlPattern: urlPattern,
	defaultEpic: text,
	defaultFeature: text,
	includePayloads: (owner, path, value) => {
		if (typeof value === "boolean" || value === "attachments" || value === "both") return;
		throw invalidOption(owner, path, 'true, false or "attachments"', value);
	},
};

/**
 * Allure Reporter
 *
 * Converts Testurio test results to Allure-compatible format and writes
 * JSON files that can be processed by `allure generate` to create
 * interactive HTML reports.
 *
 * @example
 * ```typescript
 * const scenario = new TestScenario({ name: 'API Tests', components: [server, client] });
 * scenario.addReporter(
 *   new AllureReporter({
 *     resultsDir: 'allure-results',
 *     environmentInfo: { 'Node.js': process.version },
 *   })
 * );
 * ```
 */
export class AllureReporter implements TestReporter {
	readonly name = "allure";
	readonly needsPayloads: boolean;
	private readonly options: AllureReporterOptions & { resultsDir: string };
	private writer?: AllureWriter;
	private isCustomWriter = false;
	/** By the id of the scenario: scenarios that run at the same time may share a reporter */
	private readonly runs = new Map<string | undefined, RunState>();

	constructor(options: AllureReporterOptions = {}) {
		checkOptions("AllureReporter", options, OPTION_RULES);
		this.options = { ...options, resultsDir: options.resultsDir ?? "allure-results" };
		this.needsPayloads = Boolean(options.includePayloads);
	}

	/**
	 * Get reporter options
	 */
	getOptions(): AllureReporterOptions {
		return this.options;
	}

	/**
	 * Get the writer instance. The default one makes the results directory.
	 */
	getWriter(): AllureWriter {
		this.writer ??= new FileSystemWriter(this.options.resultsDir);
		return this.writer;
	}

	/**
	 * Set a custom writer
	 */
	setWriter(writer: AllureWriter): void {
		this.writer = writer;
		this.isCustomWriter = true;
	}

	/**
	 * Called when test execution starts
	 */
	onStart({ scenario }: { name?: string; startTime: number } & Partial<EventRef>): void {
		this.runs.set(scenario?.id, { testCaseUuids: [], counts: new Map(), indexes: new Map(), afters: [] });
		// The directory may be gone since the last run
		if (!this.isCustomWriter && this.runs.size === 1) this.writer = undefined;
	}

	/**
	 * Called when a test case starts
	 */
	onTestCaseStart({ name, scenario, testCase }: { name: string } & Partial<EventRef>): void {
		const run = this.runs.get(scenario?.id);
		if (!run || !testCase) return;
		const index = run.counts.get(name) ?? 0;
		run.counts.set(name, index + 1);
		run.indexes.set(testCase.id, index);
	}

	/**
	 * Called when a test case completes
	 */
	onTestCaseComplete(result: TestCaseResult & Partial<EventRef>): void {
		const { scenario, testCaseId } = result;
		const run = this.runs.get(scenario?.id);
		const writer = this.getWriter();
		const index = run?.indexes.get(testCaseId);
		// Only with a file the ids are the same in every run
		const origin = scenario?.file
			? { scenario: scenario.id, key: keyOfExecution(testCaseId) }
			: { scenario: scenario?.name, index };
		const allureResult = convertTestCase(result, this.options, writer, origin);
		writer.writeTestResult(allureResult);
		run?.testCaseUuids.push(allureResult.uuid);
	}

	/**
	 * Called when test execution completes
	 */
	onComplete(result: TestResult & Partial<EventRef>): void {
		const id = result.scenario?.id;
		const { testCaseUuids = [], afters } = this.runs.get(id) ?? {};
		this.runs.delete(id);

		const writer = this.getWriter();
		if (!result.passed && result.totalTests === 0) {
			const failure = convertFailedRun(result, this.options);
			writer.writeTestResult(failure);
			testCaseUuids.push(failure.uuid);
		}
		writer.writeContainer(convertToContainer(result, testCaseUuids, afters));
		const { environmentInfo } = this.options;
		if (environmentInfo) writer.writeEnvironment(redactValue(environmentInfo) as typeof environmentInfo);
	}

	/**
	 * Called for an error outside of the test cases. One of the start is in the result of every test case.
	 */
	onError(error: Error, ref?: EventRef): void {
		const run = this.runs.get(ref?.scenario.id);
		if (run && run.testCaseUuids.length > 0) run.afters.push(convertStopError(error));
		// Log error but don't throw - let other reporters continue
		console.error(`[AllureReporter] Error: ${error.message}`);
	}
}
