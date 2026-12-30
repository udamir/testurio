/**
 * One execution of a test case: declares its steps, runs them and collects what went wrong.
 */

import type { Component, UnhandledError } from "../components/base/base.types";
import { createError, createWarning, type TestWarning } from "../errors/create-error";
import type { TestPlace } from "../errors/place";
import { moduleFailed, moduleName, presentFiles, SharedLimit, takeStepFiles } from "../extend/life";
import type { ResultAttachment, TestCaseResult, TestFailure, TestStepResult, TestStepStart } from "./execution.types";
import type { HandlerWatch } from "./handler-watch";
import { StepRun, summarizeStepResults, toTestStepResult } from "./step-executor";
import type { DeclarationError, TestCase } from "./test-case";
import type { TestCaseBuilder } from "./test-case-builder";
import { type DescribedError, describeError, errorText, joinTexts, plainMessage } from "./test-failure";
import { DEFAULT_STOP_TIMEOUT, isEndedBy, withLimit } from "./time-limit";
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

/** Part of the time for asking the components that the function which is called second can count on */
const KEPT_FOR_OTHER = 0.2;

export class TestCaseRun {
	readonly id: string;
	private readonly startTime = Date.now();
	private readonly lateErrors: Error[] = [];
	private readonly attachments: ResultAttachment[] = [];
	/** What went wrong when the components were asked. The failure of the test comes first */
	private readonly moduleWarnings: TestWarning[] = [];
	/** For all that components are asked. The rest of `stopTimeout` is left for closing */
	private readonly askLimit: SharedLimit;
	/** Of the components, at the moment of a cancel. What comes later may be there only because of it */
	private warnedBeforeCancel?: TestWarning[];
	private isFailureTold = false;
	private isEndTold = false;

	constructor(
		private readonly testCase: TestCase,
		private readonly builder: TestCaseBuilder,
		private readonly options: TestCaseRunOptions = {}
	) {
		this.id = testCase.renewId();
		this.askLimit = new SharedLimit((options.stopTimeout ?? DEFAULT_STOP_TIMEOUT) / 2);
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
		const components = [...new Set([...builder.getComponents(), ...steps.map(({ component }) => component)])];
		const unhandled = new UnhandledErrors(components, id);
		const tellIfFailed = async () => {
			if (isFailed()) await this.tellFailed(components);
		};
		const run = new StepRun(steps, {
			failFast: options.failFast,
			abortSignal: options.abortSignal,
			timeout: options.timeout,
			stopTimeout: options.stopTimeout,
			scenario: options.scenario,
			common: options.common,
			name,
			testCaseId: id,
			cleanupFrom: builder.cleanupFrom,
			locate: (step) => builder.locate(step),
			components: () => builder.getComponents(),
			onFailed: () => this.tellFailed(components),
			beforeCleanup: tellIfFailed,
			onStepStart: options.onStepStart,
			onStepComplete: (result, index) => options.onStepComplete?.(toTestStepResult(result, index), index),
		});
		const isFailed = (): boolean =>
			failed.length > 0 || run.hasFailed || this.lateErrors.length > 0 || unhandled.certain().length > 0;

		const noteWarnings = () => {
			this.warnedBeforeCancel = [...this.warningsOf(components), ...this.moduleWarnings];
		};
		if (failed.length === 0) options.abortSignal?.addEventListener("abort", noteWarnings, { once: true });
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
		await run.drain();
		await tellIfFailed();
		const collect = () => this.collectWarnings(run, components, failed.length === 0);
		// A warning of stepsEnded() comes too late for testCaseFailed()
		const wasWarned = options.failOnWarnings === true && collect().length > 0;
		await this.tellEnded(components, isFailed());
		const warnings = collect();
		// From here on nothing can excuse an error, so that no test case passes that was told as failed
		const noticed = new Map(unhandled.collect().map((entry) => [entry.error, entry]));
		if (isFailed() || noticed.size > 0 || (wasWarned && warnings.length > 0)) await this.tellFailed(components);
		run.end();

		for (const entry of unhandled.collect()) noticed.set(entry.error, entry);
		const describe = ({ error, testCaseId, step }: UnhandledError) =>
			describeError(error, step ? run.placeOf(step) : testCaseId ? { testCase: name } : {});
		const cleanupErrors = [...((await options.onAfterExecute?.()) ?? []), ...(await this.clearHooks(components))];
		// What modules have found since then, also while they closed
		const modules = components.filter((component) => component.endTestCase);
		for (const entry of unhandled.collect()) {
			if (modules.includes(entry.component) && !noticed.has(entry.error))
				noticed.set(entry.error, { ...entry, testCaseId: id });
		}
		if (failed.length === 0) {
			const told = new Set(warnings.map(({ message }) => message));
			const late = this.warningsOf(modules);
			warnings.push(...late.filter(({ message }) => !told.has(message)));
		}
		for (const component of modules) {
			component.noteTold?.([...noticed.keys()]);
			component.endTestCase?.(id);
		}
		options.abortSignal?.removeEventListener("abort", noteWarnings);
		this.attachments.unshift(...takeStepFiles(run.steps, this.moduleWarnings).map(({ file }) => file));
		const outside = [...noticed.values()].map(describe);
		const others = [...failed.slice(1).map(({ error }) => error), ...this.lateErrors, ...cleanupErrors];
		// After a failed declaration a step that comes too late is only a consequence
		outside.push(...others.map((error) => describeError(error, { testCase: name })));
		return this.compose(run, this.summarizeErrors(run, failed[0], outside), [...warnings, ...this.moduleWarnings]);
	}

	/** Once, whatever fails after that */
	private async tellFailed(components: readonly Component[]): Promise<void> {
		if (this.isFailureTold || this.isCancelled) return;
		this.isFailureTold = true;
		await this.ask(components, "testCaseFailed", async (component) =>
			component.testCaseFailed?.(this.id, this.testCase.name)
		);
	}

	private async tellEnded(components: readonly Component[], failed: boolean): Promise<void> {
		if (this.isCancelled) return;
		this.isEndTold = true;
		await this.ask(components, "stepsEnded", async (component) =>
			component.stepsEnded?.(this.id, failed, this.testCase.name)
		);
	}

	/** After a cancel the cleanup begins at once */
	private get isCancelled(): boolean {
		return this.options.abortSignal?.aborted === true;
	}

	/** Only those that have started: the others have nothing to look at */
	private async ask(
		components: readonly Component[],
		method: "testCaseFailed" | "stepsEnded",
		call: (component: Component) => Promise<readonly ResultAttachment[] | undefined>
	): Promise<void> {
		const startedWith = (name: typeof method) =>
			components.filter((component) => component[name] && component.isStarted());
		const started = startedWith(method);
		const [isOtherTold, other]: [boolean, typeof method] =
			method === "stepsEnded" ? [this.isFailureTold, "testCaseFailed"] : [this.isEndTold, "stepsEnded"];
		// One that never ends must leave time for the other, when a component has it
		const kept = !isOtherTold && startedWith(other).length > 0 ? KEPT_FOR_OTHER : 0;
		const answers = await Promise.all(
			started.map(async (component) => {
				const module = moduleName(component);
				try {
					return presentFiles(module, method, await this.askLimit.run(() => call(component), kept));
				} catch (error) {
					return { files: [], warnings: [moduleFailed(module, method, error)] };
				}
			})
		);
		for (const { files, warnings } of answers) {
			this.attachments.push(...files);
			this.moduleWarnings.push(...warnings);
		}
	}

	private collectWarnings(run: StepRun, components: readonly Component[], isDeclared: boolean): TestWarning[] {
		if (!isDeclared) return [];
		if (run.steps.length === 0) {
			return [createWarning("WARN_NO_STEPS", { subject: `Test case "${this.testCase.name}"`, missing: "steps" })];
		}
		const failedStep = run.results.findIndex(({ failure }) => failure);
		const end = run.setupError !== undefined ? 0 : failedStep;
		// Work that a cancel has cut could still have called a hook
		const unused = run.leftFor === undefined ? unusedHooks(run, end < 0 ? undefined : end) : [];
		return [...unused, ...this.warningsOf(components)];
	}

	private warningsOf(components: readonly Component[]): TestWarning[] {
		return components.flatMap((component) => component.getWarnings?.(this.id) ?? []);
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

		const first = setup ?? inSteps.find(({ isCleanup }) => !isCleanup) ?? inSteps[0];
		const isOfCancel = ({ error }: DescribedError) =>
			this.options.abortSignal !== undefined && isEndedBy(this.options.abortSignal, error);
		// A step that a cancel has ended hides no check that has failed
		const check = outside.find((entry) => entry.failure.status === "failed" && !isOfCancel(entry));
		const main = first && check && isOfCancel(first) ? check : first;
		const cleanup = inSteps.filter((entry) => entry.isCleanup && entry !== main);
		const told = [...(main ? [main] : []), ...inSteps];
		const others = outside.filter(
			({ error, failure }) =>
				!told.some((entry) => entry.failure.error === failure.error || entry.text.includes(plainMessage(error)))
		);
		if (!main) {
			const sorted = [...others.filter((entry) => !isOfCancel(entry)), ...others.filter(isOfCancel)];
			return { main: sorted[0], error: joinTexts(sorted.map(({ text }) => text)) || undefined };
		}

		const section = (title: string, entries: DescribedError[]) =>
			entries.length > 0 ? [`${title}:\n${joinTexts(entries.map(({ text }) => text))}`] : [];
		const sections = [...section("Errors in after()", cleanup), ...section("Errors outside of the steps", others)];
		return { main, error: [main.text, ...sections].join("\n") };
	}

	/** A cancel is the failure only when nothing else has failed. Warnings that came after it are no failure of the test */
	private withCancel(run: StepRun, outcome: Outcome, isWarned: boolean): Outcome {
		const cancel = run.leftFor ?? (isWarned ? this.options.abortSignal?.reason : undefined);
		if (outcome.main || cancel === undefined) return outcome;
		const main = describeError(cancel, { testCase: this.testCase.name });
		return { main, error: main.text };
	}

	private compose(run: StepRun, outcome: Outcome, warnings: TestWarning[]): TestCaseResult {
		const { results } = run;
		const summary = summarizeStepResults(results);
		const endTime = Date.now();
		const counted = this.warnedBeforeCancel ?? warnings;
		const mustNotWarn = !outcome.main && this.options.failOnWarnings === true;
		const isWarned = mustNotWarn && counted.length > 0;
		const { main, error } = isWarned ? outcome : this.withCancel(run, outcome, mustNotWarn && warnings.length > 0);
		const failure = main?.failure ?? (isWarned ? warningFailure(counted[0]) : undefined);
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
			error: isWarned ? joinTexts(counted.map(({ message }) => message)) : error,
			stackTrace: main?.error.stack,
			failure,
			warnings,
			...withAttachments(this.attachments),
			testCaseMetadata: this.testCase.getMetadata(),
		};
	}
}

function warningFailure(warning: TestWarning): TestFailure {
	return { status: "failed", code: warning.code, label: "Warning", error: warning };
}

function withAttachments(attachments: readonly ResultAttachment[]): Pick<TestCaseResult, "attachments"> {
	return attachments.length > 0 ? { attachments: [...attachments] } : {};
}

/** Result of a test case none of whose steps could run */
export function brokenResult(
	testCase: TestCase,
	testCaseId: string,
	startTime: number,
	{ failure, error, text }: DescribedError,
	attachments: readonly ResultAttachment[] = []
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
		...withAttachments(attachments),
		testCaseMetadata: testCase.getMetadata(),
	};
}
