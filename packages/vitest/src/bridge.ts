/**
 * Gives the reporters of testurio the results that arrive from the tests of all files.
 */

import type { EventRef, TestCaseResult, TestReporter, TestWarning } from "testurio";
import { composeResult, executionId, ReporterQueue } from "testurio/internal";
import type { TestCase, TestModule, TestSuite } from "vitest/node";
import {
	type ErrorMessage,
	errorFrom,
	plainCopy,
	type ResultArtifact,
	type ResultMessage,
	type ScenarioEnd,
	stepMessage,
	withoutPayloads,
} from "./messages";
import { fileOf, OutsideErrors, type OutsideRun, type UnhandledErrors } from "./outside-errors";

type Home = TestSuite | TestModule;

/** A scenario that the reporters know */
interface Run {
	home: Home;
	ref: EventRef;
	startTime: number;
	/** Its start gave no error */
	hasStarted: boolean;
	results: TestCaseResult[];
	/** By the id of the test */
	names: Map<string, TestName>;
}

interface TestName {
	/** With the describe() calls between the scenario and the test: `Admin > Get user` */
	name: string;
	/** The same in every run */
	key: string;
}

/** The describe() or file with the scenario of a test. undefined: it is no test of testurio */
export function homeOf(test: TestCase): Home | undefined {
	const own = test.meta().testurio;
	if (!own) return undefined;
	for (let parent: Home = test.parent; ; parent = parent.parent) {
		if (parent.meta().testurio?.scenario === own.scenario) return parent;
		if (parent.type === "module") return undefined;
	}
}

/** The describe() calls below a scenario that belong to no other one */
function* suitesOf(home: Home): Generator<TestSuite> {
	for (const suite of home.children.suites()) {
		if (suite.meta().testurio) continue;
		yield suite;
		yield* suitesOf(suite);
	}
}

/** Every scenario in a describe() or file, with that of its own */
function* homesIn(suite: Home): Generator<Home> {
	if (suite.meta().testurio) yield suite;
	for (const child of suite.children.allSuites()) if (child.meta().testurio) yield child;
}

function* testsOf(home: Home): Generator<TestCase> {
	for (const test of home.children.allTests()) if (homeOf(test) === home) yield test;
}

/** Number of the try that decides, from 1: the last one, or the last failed one with `repeats` */
function decidingTry(test: TestCase): number {
	const attempts = test.attempts();
	const failed = test.result().state === "failed" ? attempts.findLastIndex(({ state }) => state === "failed") : -1;
	return failed < 0 ? attempts.length : failed + 1;
}

const isResult = (artifact: ReturnType<TestCase["artifacts"]>[number]): artifact is ResultArtifact =>
	artifact.type === "testurio:result";

/** What this try of a test has sent. undefined: the test case did not run in it, or it was not sent */
export function sentResult(test: TestCase): ResultArtifact | undefined {
	const attempt = decidingTry(test);
	return sentResults(test).findLast((artifact) => artifact.attempt === attempt);
}

/** Of all tries */
export function sentResults(test: TestCase): ResultArtifact[] {
	return test.artifacts().filter(isResult);
}

/** For one run of Vitest */
export class Bridge {
	private readonly warnings: TestWarning[] = [];
	private readonly queue: ReporterQueue;
	/** By the id of the home */
	private readonly runs = new Map<string, Run>();
	private readonly reported = new Set<TestCase>();
	/** Tests that run now */
	private readonly running = new Set<TestCase>();
	/** Ids of the homes that are over */
	private readonly ended = new Set<string>();
	private readonly outside = new OutsideErrors();

	/** @param keepsPayloads - Somebody else reads the artifacts at the end of the run */
	constructor(
		reporters: readonly TestReporter[],
		private readonly keepsPayloads = false
	) {
		this.queue = new ReporterQueue(reporters, this.warnings);
	}

	testStarted(test: TestCase): void {
		if (homeOf(test)) this.running.add(test);
	}

	testEnded(test: TestCase): void {
		const { state } = test.result();
		if (state !== "pending") this.running.delete(test);
		if (state === "pending" || state === "skipped" || this.reported.has(test)) return;
		const home = homeOf(test);
		if (!home) return;
		this.reported.add(test);
		const sent = sentResult(test);
		this.report(test, home, finalResult(test, sent?.result), sent);
		if (this.keepsPayloads) return;
		for (const artifact of test.artifacts().filter(isResult)) artifact.result = withoutPayloads(artifact.result);
	}

	private report(test: TestCase, home: Home, ended: TestCaseResult, sent?: ResultArtifact): void {
		const run = this.runs.get(home.id) ?? this.open(home, sent?.startTime ?? ended.startTime, sent?.startErrors);
		const { name, key } = run.names.get(test.id) ?? { name: ended.name, key: test.id };
		const result = { ...ended, name, testCaseId: executionId(key, ended.startTime) };
		const { steps } = result;
		const ref = { ...run.ref, testCase: { id: result.testCaseId, name } };
		this.queue.send("onTestCaseStart", { name, ...ref });
		for (const step of steps) {
			if (step.status === "skipped") continue;
			const { status, duration, error, ...start } = stepMessage(step);
			this.queue.send("onStepStart", { ...start, ...ref });
			this.queue.send("onStepComplete", { ...step, ...ref });
		}
		this.queue.send("onTestCaseComplete", { ...result, ...ref });
		run.results.push(result);
	}

	/** Called for every describe() and file */
	suiteEnded(suite: Home): void {
		// Vitest does not tell the end of a describe() that did not run because of a hook around it
		for (const home of homesIn(suite)) this.homeEnded(home);
	}

	private homeEnded(home: Home): void {
		if (this.ended.has(home.id)) return;
		this.ended.add(home.id);
		// The messages of Vitest about a test and its describe() may overtake each other
		for (const test of testsOf(home)) this.testEnded(test);
		const { end } = home.meta().testurio ?? {};
		const errors = [home, ...suitesOf(home)].flatMap((suite) => suite.errors());
		let run = this.runs.get(home.id);
		if (!run && isLeftOut(home)) {
			for (const error of errorsAround(home)) {
				errors.push(error);
				this.outside.tellError(moduleOf(home), error);
			}
		}
		if (!run && errors.length > 0) run = this.open(home, end?.startTime ?? Date.now());
		if (run) this.close(run, end, errors.map(shownError));
	}

	/**
	 * Returns the warnings about the reporters when they have handled everything.
	 *
	 * @param unhandled - Errors that Vitest could not give to a test or file
	 * @param isCancelled - Tests that did not run are missing on purpose
	 */
	async finish(
		modules: readonly TestModule[],
		unhandled: UnhandledErrors,
		isCancelled: boolean
	): Promise<readonly TestWarning[]> {
		for (const home of modules.flatMap((module) => [...homesIn(module)])) {
			if (!this.ended.has(home.id)) this.homeCrashed(home, isCancelled);
		}
		for (const run of this.outside.collect(modules, unhandled, isCancelled)) this.reportOutside(run);
		await this.queue.settled();
		return this.warnings;
	}

	/** The process of its file has ended before its end */
	private homeCrashed(home: Home, isCancelled: boolean): void {
		const tests = [...testsOf(home)];
		for (const test of tests) this.testEnded(test);
		const cut = isCancelled ? [] : tests.filter((test) => this.running.has(test));
		// The scenario and its test have the same text, because it is one error
		const end = cut.length > 0 ? "during a test" : "before the scenario was over";
		const lost: ErrorMessage = { name: "Error", message: `The process of the test file has ended ${end}.` };
		for (const test of cut) {
			const startTime = test.diagnostic()?.startTime ?? Date.now();
			const result = passedResult(test.name, startTime, Date.now() - startTime);
			this.report(test, home, failedResult(result, errorFrom(lost)));
		}
		const isWaiting = !isCancelled && tests.some((test) => test.result().state === "pending");
		const run = this.runs.get(home.id) ?? (isWaiting ? this.open(home, Date.now()) : undefined);
		if (!run) return;
		this.outside.tellCrash(moduleOf(home));
		this.close(run, home.meta().testurio?.end, [lost]);
	}

	/** Like a scenario without test cases that has failed */
	private reportOutside({ name, file, errors }: OutsideRun): void {
		const ref: EventRef = { scenario: { id: name, name, ...(file !== undefined && { file }) } };
		const time = Date.now();
		this.queue.send("onStart", { name, startTime: time, ...ref });
		for (const error of errors) this.queue.send("onError", errorFrom(error), ref);
		const error = errors.map(({ message }) => message).join("\n");
		const times = { startTime: time, endTime: time };
		const result = composeResult({ name, ...times, testCases: [], warnings: [], error, stackTrace: errors[0]?.stack });
		this.queue.send("onComplete", { ...result, ...ref });
	}

	private open(home: Home, startTime: number, startErrors: readonly ErrorMessage[] = []): Run {
		const name = home.meta().testurio?.scenario ?? "";
		const id = stableId(home, name);
		const ref: EventRef = { scenario: { id, name, file: fileOf(moduleOf(home)) } };
		const run: Run = {
			home,
			ref,
			startTime,
			hasStarted: startErrors.length === 0,
			results: [],
			names: namesIn(home, id),
		};
		this.runs.set(home.id, run);
		this.queue.send("onStart", { name, startTime, ...ref });
		for (const error of startErrors) this.queue.send("onError", errorFrom(error), ref);
		return run;
	}

	/** @param errors - All that Vitest has for the scenario, also those of testurio */
	private close(
		{ home, ref, startTime, hasStarted, results }: Run,
		end: ScenarioEnd | undefined,
		errors: ErrorMessage[]
	): void {
		this.runs.delete(home.id);
		// Those of testurio come with their class; the others are from hooks of the user, or from a crash
		const others = errors.filter(({ message }) => !hasLines(end?.error, message));
		// Hooks of the user fail before the scenario stops, or it has stopped without an error
		for (const error of [...others, ...(end?.stopErrors ?? [])]) this.queue.send("onError", errorFrom(error), ref);
		const theirs = others.map(({ message }) => message);
		const texts = (hasStarted ? [...theirs, end?.error] : [end?.error, ...theirs]).filter(Boolean);
		const result = composeResult({
			name: ref.scenario.name,
			startTime,
			endTime: end?.endTime ?? Date.now(),
			testCases: results,
			warnings: end?.warnings ?? [],
			error: texts.join("\n") || undefined,
			stackTrace: (hasStarted ? others[0]?.stack : undefined) ?? end?.stackTrace ?? others[0]?.stack,
		});
		this.queue.send("onComplete", { ...result, ...ref });
	}
}

const moduleOf = (home: Home): TestModule => (home.type === "module" ? home : home.module);

/**
 * The same in every run: Vitest knows all scenarios of a file, also those that a filter leaves out. Scenarios with
 * equal names in one file have a number, in the order of the file.
 */
function stableId(home: Home, name: string): string {
	const file = moduleOf(home);
	const namesakes = [...homesIn(file)].filter((other) => other.meta().testurio?.scenario === name);
	const index = namesakes.findIndex(({ id }) => id === home.id);
	return `${fileOf(file)}${index > 0 ? `#${index + 1}` : ""}: ${name}`;
}

/** Of all tests that Vitest has collected. Equal names have a number in their key, in the order of the file. */
function namesIn(home: Home, scenarioId: string): Map<string, TestName> {
	const counts = new Map<string, number>();
	const names = new Map<string, TestName>();
	for (const test of testsOf(home)) {
		const path = [test.name];
		for (let { parent } = test; parent.type === "suite" && parent.id !== home.id; { parent } = parent) {
			path.unshift(parent.name);
		}
		const name = path.join(" > ");
		const index = counts.get(name) ?? 0;
		counts.set(name, index + 1);
		names.set(test.id, { name, key: JSON.stringify([scenarioId, name, index]) });
	}
	return names;
}

/** Whether the lines of `part` stand in the text, not only a piece of a line */
function hasLines(text: string | undefined, part: string): boolean {
	return `\n${text ?? ""}\n`.includes(`\n${part}\n`);
}

/** Whether tests that nobody has marked or filtered out did not run */
function isLeftOut(home: Home): boolean {
	return [...testsOf(home)].some((test) => test.options.mode === "run" && test.result().state === "skipped");
}

/** Of the hooks around a scenario: one of them kept it from running */
function errorsAround(home: Home): ShownError[] {
	const errors: ShownError[] = [];
	for (let suite = home; suite.type !== "module"; ) {
		suite = suite.parent;
		errors.push(...suite.errors());
	}
	return errors;
}

type ShownError = ReturnType<Home["errors"]>[number];

function shownError({ name = "Error", message, stack }: ShownError): ErrorMessage {
	return plainCopy({ name, message: message || "Error without a message", stack });
}

/** Names of the errors of checks */
const CHECKS = ["AssertionError", "AssertionFailedError", "ExpectAssertionError"];

/** The result as Vitest shows it: a hook, an expect.soft() or `fails` can change that of a test case */
function finalResult(test: TestCase, sent: ResultMessage | undefined): TestCaseResult {
	const attempt = test.attempts()[decidingTry(test) - 1];
	const { startTime = Date.now(), duration = 0 } = attempt ?? {};
	const result = sent ? withError(sent) : passedResult(test.name, startTime, duration);
	const { state, errors = [] } = test.result();
	if (state !== "failed") {
		return { ...result, status: "passed", passed: true, error: undefined, stackTrace: undefined, failure: undefined };
	}
	const [error] = attempt?.errors ?? errors;
	return result.passed && error ? failedResult(result, errorFrom(shownError(error))) : result;
}

function failedResult(result: TestCaseResult, error: Error): TestCaseResult {
	const { name: label, message, stack: stackTrace } = error;
	const status = CHECKS.includes(label) ? "failed" : "broken";
	return { ...result, status, passed: false, error: message, stackTrace, failure: { status, label, error } };
}

function withError({ failure, ...result }: ResultMessage): TestCaseResult {
	if (!failure) return result;
	const error = errorFrom({ name: failure.label, message: result.error ?? "", stack: result.stackTrace });
	return { ...result, failure: { ...failure, error } };
}

/** Of a test case whose result did not arrive */
function passedResult(name: string, startTime: number, duration: number): TestCaseResult {
	const counts = { passedSteps: 0, failedSteps: 0, skippedSteps: 0, totalSteps: 0 };
	const times = { startTime, duration, endTime: startTime + duration };
	return { testCaseId: "", name, status: "passed", passed: true, ...times, steps: [], ...counts, warnings: [] };
}
