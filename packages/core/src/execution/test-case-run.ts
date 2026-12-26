/**
 * One execution of a test case: declares its steps, runs them and collects what went wrong.
 */

import { setImmediate } from "node:timers/promises";
import type { Component } from "../components/base/base.types";
import { createError, createWarning, type TestWarning } from "../errors/create-error";
import type { TestPlace } from "../errors/place";
import type { TestCaseResult, TestFailure, TestStepResult, TestStepStart } from "./execution.types";
import type { HandlerWatch } from "./handler-watch";
import { StepRun, summarizeStepResults, toTestStepResult } from "./step-executor";
import type { DeclarationError, TestCase } from "./test-case";
import type { TestCaseBuilder } from "./test-case-builder";
import { type DescribedError, describeError, errorText, joinTexts, plainMessage } from "./test-failure";
import { DEFAULT_STOP_TIMEOUT, DRAIN_LIMIT, withLimit } from "./time-limit";
import { UnhandledErrors } from "./unhandled-errors";
import { unusedHooks } from "./unused-hooks";

export interface TestCaseRunOptions {
	/** Default true */
	failFast?: boolean;
	/** Cancels the test case: its after() steps still run */
	abortSignal?: AbortSignal;
	/** Limit for the steps, and again for those of after() (ms). undefined or 0: no limit */
	timeout?: number;
	/** Default false */
	failOnWarnings?: boolean;
	onStepStart?: (step: TestStepStart, index: number) => void;
	onStepComplete?: (result: TestStepResult, index: number) => void;
	/** Called after steps are built but before execution, allows processing pending components */
	onBeforeExecute?: () => void | Promise<void>;
	/** Called when the steps have ended, to undo `onBeforeExecute`. Returned errors fail the test case. */
	onAfterExecute?: () => Promise<Error[]>;
	/** Limit for clearing the hooks of one component, and for the after() steps after a cancel (ms). Default 5000, 0: no limit */
	stopTimeout?: number;
	/** The TestScenario object */
	scenario?: object;
	/** Handlers of init() */
	common?: HandlerWatch;
}

interface Outcome {
	/** What went wrong first */
	main?: DescribedError;
	error?: string;
}

export class TestCaseRun {
	readonly id: string;
	private readonly startTime = Date.now();
	private readonly lateErrors: Error[] = [];

	constructor(
		private readonly testCase: TestCase,
		private readonly builder: TestCaseBuilder,
		private readonly options: TestCaseRunOptions = {}
	) {
		this.id = testCase.renewId();
	}

	/** Never rejects */
	async run(): Promise<TestCaseResult> {
		try {
			return await this.runSteps();
		} catch (error) {
			return brokenResult(
				this.testCase,
				this.id,
				this.startTime,
				describeError(error, { testCase: this.testCase.name })
			);
		}
	}

	private async runSteps(): Promise<TestCaseResult> {
		const { builder, options, id } = this;
		builder.setTestCaseId(id, this.testCase.name);
		const failed = this.testCase.declareSteps(builder);
		builder.seal((error) => this.lateErrors.push(error));

		const { name } = this.testCase;
		const steps = builder.getSteps();
		const run = new StepRun(steps, {
			failFast: options.failFast,
			abortSignal: options.abortSignal,
			timeout: options.timeout,
			stopTimeout: options.stopTimeout,
			scenario: options.scenario,
			common: options.common,
			name,
			cleanupFrom: builder.cleanupFrom,
			locate: (step) => builder.locate(step),
			components: () => builder.getComponents(),
			onStepStart: options.onStepStart,
			onStepComplete: (result, index) => options.onStepComplete?.(toTestStepResult(result, index), index),
		});
		const components = [...new Set([...builder.getComponents(), ...run.components])];
		const unhandled = new UnhandledErrors(components, id);

		if (failed.length > 0) run.abandon(failed[0].error);
		if (failed.length === 0 || builder.cleanupFrom < steps.length) {
			try {
				await run.setup("the start of its components", async () => options.onBeforeExecute?.());
			} catch (error) {
				run.abandon(error);
			}
			await run.registerHooks(id);
		}
		await run.execute();
		await this.drain(run, components);
		run.end();

		const outside = unhandled
			.collect()
			.map(({ error, testCaseId }) => describeError(error, testCaseId ? { testCase: name } : {}));
		const warnings = this.collectWarnings(run, components, failed.length === 0);
		const cleanupErrors = [...((await options.onAfterExecute?.()) ?? []), ...(await this.clearHooks(components))];
		const others = [...failed.slice(1).map(({ error }) => error), ...this.lateErrors, ...cleanupErrors];
		// After a failed declaration a step that comes too late is only a consequence
		outside.push(...others.map((error) => describeError(error, { testCase: name })));
		return this.compose(run, this.summarizeErrors(run, failed[0], outside), warnings);
	}

	/** Wait for handlers that still run: they may find an error */
	private async drain(run: StepRun, components: readonly Component[]): Promise<void> {
		if (run.timedOut) return;
		const endsAt = performance.now() + Math.min(DRAIN_LIMIT, run.remaining);
		for (;;) {
			const watched = [...run.watch.running, ...(this.options.common?.running ?? [])].map(({ done }) => done);
			const running = [...watched, ...components.flatMap((component) => component.runningHandlers?.(this.id) ?? [])];
			const left = endsAt - performance.now();
			if (running.length === 0 || left <= 0) return;
			await withLimit(Promise.allSettled(running), left, () => new Error("still running")).catch(() => {});
			// The component gets the result a little later
			await setImmediate();
		}
	}

	private collectWarnings(run: StepRun, components: readonly Component[], isDeclared: boolean): TestWarning[] {
		if (!isDeclared) return [];
		if (run.steps.length === 0) {
			return [createWarning("WARN_NO_STEPS", { subject: `Test case "${this.testCase.name}"`, missing: "steps" })];
		}
		const failedStep = run.results.findIndex(({ failure }) => failure);
		const end = run.setupError !== undefined ? 0 : failedStep;
		return [
			...unusedHooks(run, end < 0 ? undefined : end),
			...components.flatMap((component) => component.getWarnings?.(this.id) ?? []),
		];
	}

	/** Once for each component, whatever happened before */
	private async clearHooks(components: readonly Component[]): Promise<Error[]> {
		const limit = this.options.stopTimeout ?? DEFAULT_STOP_TIMEOUT;
		const outcomes = await Promise.all(
			components.map(async (component) => {
				const clear = async () => component.clearHooks(this.id);
				try {
					await withLimit(clear(), limit, () => new Error(`no answer within ${limit} ms`));
					return undefined;
				} catch (cause) {
					const reason = `clearing the hooks failed: ${describeError(cause).error.message}`;
					const details = { component: component.name, componentType: component.kind, reason };
					return createError("ERR_COMPONENT_STOP", details, { cause });
				}
			})
		);
		return outcomes.filter((error) => error !== undefined);
	}

	/** The first error, those of after(), and at last the ones outside of the steps. Each is told once. */
	private summarizeErrors(run: StepRun, failed: DeclarationError | undefined, outside: DescribedError[]): Outcome {
		const { cleanupFrom } = this.builder;
		const { name } = this.testCase;
		const inSteps = run.results.flatMap(({ failure, error }, index) =>
			failure && error ? [{ failure, error, text: errorText(error), isCleanup: index >= cleanupFrom }] : []
		);
		const place: TestPlace = { testCase: name, stepName: failed && `${failed.method}()` };
		const setup = run.setupError === undefined ? undefined : describeError(run.setupError, place);

		const main = setup ?? inSteps.find(({ isCleanup }) => !isCleanup) ?? inSteps[0];
		const cleanup = inSteps.filter((entry) => entry.isCleanup && entry !== main);
		const told = [...(main ? [main] : []), ...inSteps];
		const others = outside.filter(
			({ error, failure }) =>
				!told.some((entry) => entry.failure.error === failure.error || entry.text.includes(plainMessage(error)))
		);
		if (!main) return { main: others[0], error: joinTexts(others.map(({ text }) => text)) || undefined };

		const section = (title: string, entries: DescribedError[]) =>
			entries.length > 0 ? [`${title}:\n${joinTexts(entries.map(({ text }) => text))}`] : [];
		const sections = [...section("Errors in after()", cleanup), ...section("Errors outside of the steps", others)];
		return { main, error: [main.text, ...sections].join("\n") };
	}

	private compose(run: StepRun, { main, error }: Outcome, warnings: TestWarning[]): TestCaseResult {
		const { results } = run;
		const summary = summarizeStepResults(results);
		const endTime = Date.now();
		const isWarned = !main && this.options.failOnWarnings === true && warnings.length > 0;
		const failure = main?.failure ?? (isWarned ? warningFailure(warnings[0]) : undefined);
		return {
			testCaseId: this.id,
			name: this.testCase.name,
			status: failure?.status ?? "passed",
			passed: failure === undefined,
			duration: endTime - this.startTime,
			startTime: this.startTime,
			endTime,
			steps: results.map(toTestStepResult),
			passedSteps: summary.passed,
			// A test case can fail outside of its steps
			failedSteps: failure ? Math.max(1, summary.failed) : 0,
			skippedSteps: summary.skipped,
			totalSteps: summary.total,
			error: isWarned ? joinTexts(warnings.map(({ message }) => message)) : error,
			stackTrace: main?.error.stack,
			failure,
			warnings,
			testCaseMetadata: this.testCase.getMetadata(),
		};
	}
}

function warningFailure(warning: TestWarning): TestFailure {
	return { status: "failed", code: warning.code, label: "Warning", error: warning };
}

/** Result of a test case none of whose steps could run */
export function brokenResult(
	testCase: TestCase,
	testCaseId: string,
	startTime: number,
	{ failure, error, text }: DescribedError
): TestCaseResult {
	const endTime = Date.now();
	return {
		testCaseId,
		name: testCase.name,
		status: "broken",
		passed: false,
		duration: endTime - startTime,
		startTime,
		endTime,
		steps: [],
		passedSteps: 0,
		failedSteps: 1,
		skippedSteps: 0,
		totalSteps: 0,
		error: text,
		stackTrace: error.stack,
		failure: { ...failure, status: "broken" },
		warnings: [],
		testCaseMetadata: testCase.getMetadata(),
	};
}
