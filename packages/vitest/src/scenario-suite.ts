/**
 * A scenario in a describe() or file of Vitest: it starts before the first and stops after the last of its tests.
 */

import type { TestCase, TestResult, TestScenario } from "testurio";
import { type ScenarioSession, toError } from "testurio/internal";
import { inOwnWords } from "./checks";
import { vitestError } from "./errors";
import { failureOf, setFrames } from "./failure";
import type { Flow, Member } from "./flow";
import { beforeTests, checkKept, stopKeptOfRun, throwAll } from "./kept";
import { type ErrorMessage, errorMessage, hiddenWarnings, plainCopy } from "./messages";
import { cancelOnSignal, ignoreSignals } from "./stop-signals";
import { type ScenarioStart, type TryContext, TryReport } from "./try-report";
import {
	afterAll,
	aroundAll,
	commandSettings,
	currentPosition,
	currentTasks,
	describe,
	isCollected,
	isLoaded,
	isSelected,
	type Mode,
	outcomeOf,
	type Position,
	printsWarnings,
	reporterSettings,
	type Suite,
	type Task,
	test,
} from "./vitest-api";

/** Name of the scenario in each describe() or file */
const homes = new WeakMap<object, string>();

const keyOf = ({ suite, file }: Position) => suite ?? file;

export interface OwnTest {
	testCase: TestCase;
	mode: Mode;
	/** It cannot run: what is wrong with its declaration */
	error?: Error;
	concurrent: boolean;
	flow?: Flow;
	/** Line of a stack, for errors without a line in the test */
	place?: string;
}

export interface SuiteSettings {
	/** Its tests and groups run at the same time */
	concurrent: boolean;
	/** Line of a stack where the scenario was declared */
	place?: string;
}

export class ScenarioSuite {
	private readonly home = currentPosition();
	private readonly own: Array<{ name: string; task: Task }> = [];
	private readonly errors: Error[] = [];
	private session?: ScenarioSession;
	private startError?: Error;
	/** Ends when the scenario has stopped */
	private endOnSignal?: () => void;
	private isStopped = false;
	/** Errors outside of the test cases since the start, or since its end */
	private readonly failures: ErrorMessage[] = [];
	private readonly startInfo: ScenarioStart = { startTime: 0, errors: [] };

	/** Fails when the current describe() or file has a scenario already */
	constructor(
		private readonly scenario: TestScenario,
		private readonly settings: SuiteSettings
	) {
		const otherScenario = homes.get(keyOf(this.home));
		if (otherScenario !== undefined) {
			throw vitestError("ERR_SCENARIO_SUITE", { scenario: scenario.name, otherScenario });
		}
		homes.set(keyOf(this.home), scenario.name);
		this.meta.testurio = { scenario: scenario.name, pid: reporterSettings()?.steps ? process.pid : undefined };
		ignoreSignals(stopKeptOfRun);
		beforeTests(() => this.start());
		afterAll(() => this.stop(), 0);
		// Vitest leaves out the rest of the afterAll() hooks when one of the user fails, but not what is around them
		aroundAll(async (runSuite) => {
			await runSuite();
			await this.stop();
		}, 0);
	}

	/** Of the describe() or file: Vitest sends it to the reporter */
	private get meta(): Suite["meta"] {
		return keyOf(this.home).meta;
	}

	/** Fails when a test or group cannot be added where the call stands */
	checkPosition(method: string, name: unknown): Position {
		const { file, suite: homeSuite } = this.home;
		if (isLoaded(file)) {
			const error = lateError(method, name);
			// It fails the scenario also when the user catches it
			this.errors.push(error);
			throw error;
		}
		const position = currentPosition();
		let { suite } = position;
		while (homeSuite && suite && suite !== homeSuite) suite = suite.suite;
		if (homeSuite && !suite) {
			throw vitestError("ERR_TEST_OUTSIDE_SCENARIO", { method, name, suite: `describe("${homeSuite.name}")` });
		}
		return position;
	}

	/** The describe() calls between the scenario and a test follow the scenario, not what is around it */
	alignSuites(suite: Suite | undefined): void {
		for (let parent = suite; parent && parent !== this.home.suite; parent = parent.suite) {
			parent.concurrent = this.settings.concurrent;
		}
	}

	/** Vitest looks for the line of the user on a short stack: this is called with few calls in between */
	addTest(own: OwnTest): Task | undefined {
		const { testCase, mode, flow } = own;
		const report = { shown: new Set<string>(), places: [own.place, this.settings.place] };
		const member: Member = {
			name: testCase.name,
			isSkipped: mode === "skip",
			outcome: () => task && outcomeOf(task),
			run: (context) => this.runTestCase(own, context),
		};
		flow?.add(member);
		const add = mode === "run" ? test : test[mode];
		const meta = { testurio: { scenario: this.scenario.name } };
		add(testCase.name, { timeout: 0, concurrent: own.concurrent, meta }, async (test) => {
			const inFlow = this.startError ? undefined : flow;
			const note = inFlow?.skipNote(member);
			if (note) test.skip(note);
			const context = { signal: test.signal, report: new TryReport(test, report) };
			const error = await (inFlow ? inFlow.run(member, context) : member.run(context));
			await context.report.end(testCase, this.startInfo, error);
			if (error) throw error;
		});
		const task = currentTasks().at(-1);
		if (task) this.own.push({ name: testCase.name, task });
		return task;
	}

	/** A describe() that runs beside the tests of the scenario like one of them */
	addGroup(name: string, mode: Mode, { keepsOrder }: { keepsOrder: boolean }, declare: () => void): void {
		const add = mode === "run" ? describe : describe[mode];
		// A flow has its order also when the user shuffles the tests
		const order = keepsOrder ? { shuffle: false } : {};
		add(name, { concurrent: this.settings.concurrent, ...order }, declare);
	}

	private async start(): Promise<void> {
		for (const { name, task } of this.own) {
			if (!isCollected(task)) this.errors.push(lateError("test", name));
		}
		if (!this.own.some(({ task }) => isSelected(task))) return;
		const { startInfo, failures } = this;
		startInfo.startTime = Date.now();
		try {
			const { timeout, defaultTimeout, failOnWarnings } = commandSettings() ?? {};
			const onError = (error: Error) => failures.push(errorMessage(error));
			const session = this.scenario.session({ checkKept, onError, timeout, defaultTimeout, failOnWarnings });
			this.session = session;
			this.endOnSignal = cancelOnSignal(session);
			this.startError = await session.start();
		} catch (error) {
			this.startError = toError(inOwnWords(error));
			setFrames(this.startError, [this.settings.place]);
		}
		startInfo.errors.push(...failures.splice(0));
	}

	private async runTestCase(
		{ testCase, error, place }: OwnTest,
		{ signal, report }: TryContext
	): Promise<Error | undefined> {
		const { session, startError } = this;
		if (!session) return startError ?? new Error("The scenario is not started.");
		if (error && !startError) return error;
		// Then after(), stop() and the components have less time
		const cancel = () => session.cancel(toError(signal.reason));
		signal.addEventListener("abort", cancel, { once: true });
		try {
			const result = await session.runTestCase(testCase, { signal, ...report.callbacks });
			report.add(result);
			return result.passed ? undefined : failureOf(result, startError ? this.settings.place : place);
		} finally {
			signal.removeEventListener("abort", cancel);
		}
	}

	/** Only the first call does something */
	private async stop(): Promise<void> {
		if (this.isStopped) return;
		this.isStopped = true;
		const result = await this.session?.stop();
		this.endOnSignal?.();
		if (result) this.reportEnd(result);
		// Every test has shown the error of the start
		const shown = this.startError ? result?.testCases[0]?.error : undefined;
		const text = result?.error?.replace(shown ?? "", "").trim();
		if (text) {
			const error = new Error(text);
			setFrames(error, [this.settings.place]);
			this.errors.push(error);
		}
		throwAll(this.errors);
	}

	private reportEnd({ startTime, endTime, error, stackTrace, warnings }: TestResult): void {
		if (printsWarnings()) for (const text of hiddenWarnings(warnings, error)) console.warn(text);
		if (!reporterSettings()) return;
		const lateErrors = this.errors.map(errorMessage);
		const stopErrors = [...this.failures, ...lateErrors];
		const texts = [error, ...lateErrors.map(({ message }) => message)].filter(Boolean);
		const end = { startTime, endTime, error: texts.join("\n") || undefined, stackTrace, warnings, stopErrors };
		this.meta.testurio = { scenario: this.scenario.name, end: plainCopy(end) };
	}
}

function lateError(method: string, name: unknown): Error {
	return vitestError("ERR_LATE_TEST", { method, name });
}

/** Where scenarioTest() or scenarioTests() is called. Fails while the tests run. */
export function openPosition(method: string, name: unknown): Position {
	const position = currentPosition();
	if (isLoaded(position.file)) throw lateError(method, name);
	return position;
}
