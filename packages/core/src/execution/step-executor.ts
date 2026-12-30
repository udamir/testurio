/**
 * Step Executor
 *
 * Implements three-phase execution model for test steps:
 * - Phase 1: Register hooks (for steps with mode="hook" or mode="wait")
 * - Phase 2: Execute steps (call component.executeStep for each step)
 * - Phase 3: Cleanup (call component.clearHooks for each component)
 */

import { setImmediate } from "node:timers/promises";
import type { Component } from "../components/base/base.types";
import type { Hook } from "../components/base/hook.types";
import type { Step, StepMetadata, StepType } from "../components/base/step.types";
import { stepOperation } from "../components/base/wait-message";
import { createError } from "../errors/create-error";
import type { TestPlace } from "../errors/place";
import { redactPair, redactValue } from "../errors/redact";
import type { TimeoutError } from "../errors/testurio-error";
import type {
	AssertionResult,
	StepExecutionResult,
	StepInfo,
	TestStepResult,
	TestStepStart,
	TestStepStatus,
} from "./execution.types";
import { HandlerWatch } from "./handler-watch";
import { runInContext } from "./run-context";
import { stepName } from "./step-names";
import { describeError, errorText } from "./test-failure";
import {
	CANCEL_LIMIT,
	DEFAULT_STOP_TIMEOUT,
	Deadline,
	DRAIN_LIMIT,
	limitAfterCancel,
	patience,
	withLimit,
} from "./time-limit";

// =============================================================================
// Types
// =============================================================================

/**
 * Step execution options
 */
export interface StepExecutionOptions {
	/** Stop execution on first failure */
	failFast?: boolean;
	/** Index of the first `after()` step: these steps run also when an earlier step failed */
	cleanupFrom?: number;
	/** Limit for all steps before `cleanupFrom` together, and again for the others (ms). undefined or 0: no limit */
	timeout?: number;
	/** Ends the steps before `cleanupFrom`. The others run, but not longer than `stopTimeout` from then on. */
	abortSignal?: AbortSignal;
	/** Limit for the steps from `cleanupFrom` on after `abortSignal` (ms), 0: no limit. Default 5000 */
	stopTimeout?: number;
	/** Callback before each step that is run */
	onStepStart?: (step: TestStepStart, index: number) => void;
	/** Callback after each step that was run */
	onStepComplete?: (result: StepExecutionResult, index: number) => void;
}

/** What the scenario adds */
export interface StepRunOptions extends StepExecutionOptions {
	/** Name of the test case, for messages */
	name?: string;
	/** For `drain()`. undefined for the steps of init() and stop() */
	testCaseId?: string;
	/** Instead of a name: the steps are those of the scenario */
	phase?: "init" | "stop";
	/** The TestScenario object */
	scenario?: object;
	/** All components of the test case, for messages. Default: those of the steps */
	components?: () => Iterable<Component>;
	/** Where in the test a step was declared */
	locate?: (step: Step) => string | undefined;
	/** Handlers of init(), which work for every test case */
	common?: HandlerWatch;
	/** Called when a step or the setup has failed: before the next step. Not after a cancel. May be called again. */
	onFailed?: () => Promise<void>;
	/** Called before after() begins, whatever has happened */
	beforeCleanup?: () => Promise<void>;
	/** Its end gives up what the steps wait for, but aborts nothing: their hooks live on */
	waitLimit?: Deadline;
}

interface Activity {
	name: string;
	since: number;
	step?: Step;
}

// =============================================================================
// Three-Phase Executor
// =============================================================================

/**
 * Execute steps using three-phase model.
 *
 * Phase 1: Register all hooks BEFORE any step execution
 *   - For each step with mode="hook" or mode="wait", call component.registerHook()
 *   - This ensures hooks are ready to catch messages before actions run
 *
 * Phase 2: Execute steps in order
 *   - For each step, call component.executeStep()
 *   - Component handles mode-specific behavior internally
 *
 * Phase 3: Cleanup (always runs, even on error)
 *   - For each component, call component.clearHooks(testCaseId)
 *
 * @param steps - Array of Step objects (pure data, no action functions)
 * @param testCaseId - Test case ID for hook isolation
 * @param options - Execution options
 * @returns One result for each step; steps that did not run have the status "skipped"
 */
export async function executeSteps(
	steps: Step[],
	testCaseId: string,
	options: StepExecutionOptions = {}
): Promise<StepExecutionResult[]> {
	const run = new StepRun(steps, options);
	try {
		await run.registerHooks(testCaseId);
		await run.execute();
	} finally {
		run.end();
		await Promise.allSettled([...run.components].map(async (component) => component.clearHooks(testCaseId)));
	}
	if (run.setupError !== undefined) throw run.setupError;
	return run.results;
}

/** One execution of the steps of a test case, or of init() or stop() */
export class StepRun {
	readonly components: ReadonlySet<Component>;
	readonly watch: HandlerWatch;
	/** Hooks of the steps, as far as the components returned them */
	readonly hooks = new Map<Step, Hook>();
	/** What failed outside of a single step while the hooks were registered */
	setupError?: unknown;
	/** The cancel that came while drain() waited. The work that still ran has shown nothing, so nothing has passed */
	leftFor?: unknown;

	private readonly outcomes = new Map<Step, StepExecutionResult>();
	private readonly numbers = new Map<Step, number>();
	/** Steps whose hook is being registered */
	private readonly pendingHooks = new Set<Step>();
	/** Registrations for after() that have not ended when they were needed last */
	private readonly openHooks = new Map<Step, Promise<Hook | undefined>>();
	/** Phase 1.5 of these components, while the time has ended before it began */
	private prepare?: (components: Iterable<Component>) => Promise<unknown>[];
	private readonly cleanupFrom: number;
	/** Of the steps before after() */
	private readonly main: Deadline;
	/** Of the after() steps, from the first of them on */
	private cleanup?: Deadline;
	/** What was running when the steps that clean up began */
	private earlier: ReadonlySet<Promise<unknown>> = new Set();
	private activity: Activity = { name: "the setup", since: performance.now() };
	private failed = false;

	constructor(
		readonly steps: readonly Step[],
		private readonly options: StepRunOptions = {}
	) {
		this.components = new Set(steps.map((step) => step.component));
		this.cleanupFrom = options.cleanupFrom ?? steps.length;
		this.main = options.phase === "stop" ? this.startCleanup() : this.startDeadline(options.abortSignal);
		this.watch = new HandlerWatch((step, handler, call) => {
			this.deadlineOf(step).signal.throwIfAborted();
			return this.inContext(`${this.nameWithNumber(step)}, in ${handler}()`, call);
		});
		for (const [index, step] of steps.entries()) {
			this.numbers.set(step, index + 1);
			this.watch.add(step);
		}
	}

	/** Run something that belongs to the setup of the test case within its time limit */
	async setup<T>(name: string, work: () => T | Promise<T>): Promise<T> {
		this.activity = { name, since: performance.now() };
		return this.main.race(work);
	}

	/**
	 * Phases 1 and 1.5. All hooks are registered at once. An error belongs to the step of the hook, and
	 * then only the after() steps will run. When the time ends here, `prepareCleanup()` does the rest for them.
	 *
	 * @param testCaseId - undefined for hooks of init() and stop()
	 */
	async registerHooks(testCaseId?: string): Promise<void> {
		const hookSteps = this.steps.filter((step) => step.mode !== "action");
		const startTime = Date.now();
		await Promise.all(
			hookSteps.map((step) => {
				this.pendingHooks.add(step);
				const register = async () => step.component.registerHook(step);
				if (!this.isCleanup(step)) return this.awaitHook(step, this.main, register, startTime);
				// Goes on when the time of the other steps is over
				const registration = register();
				registration.catch(() => {});
				this.openHooks.set(step, registration);
				return this.awaitHook(step, this.main, () => registration, startTime);
			})
		);
		if (testCaseId === undefined) return;
		// Phase 1.5: setup that needs all hooks, for example the subscription to their topics
		const prepare = (components: Iterable<Component>) =>
			[...components].map(async (component) => component.afterHooksRegistered?.(testCaseId));
		// When the test case is cancelled already, its first step reports that
		if (this.main.signal.aborted) this.prepare = prepare;
		if (this.failed || this.main.signal.aborted) return;

		try {
			await this.setup("the setup of its components", () => Promise.all(prepare(this.components)));
		} catch (error) {
			this.abandon(error);
		}
	}

	private async awaitHook(
		step: Step,
		deadline: Deadline,
		register: () => Promise<Hook | undefined>,
		startTime: number
	): Promise<void> {
		try {
			const hook = await this.wait(deadline, register);
			if (hook) this.hooks.set(step, hook);
		} catch (error) {
			const isOver = deadline.signal.aborted;
			if (isOver && deadline === this.main && this.openHooks.has(step)) return;
			// At the end of the time one step stands for all that were still busy
			if (!this.failed || !isOver || deadline !== this.main) this.fail(step, error, startTime);
		}
		this.openHooks.delete(step);
		this.pendingHooks.delete(step);
	}

	/** Phases 1 and 1.5 of the after() steps, when the time of the others ended before */
	private async prepareCleanup(): Promise<void> {
		const cleanup = this.startCleanup();
		this.cleanup = cleanup;
		if (!this.prepare) return;

		this.activity = { name: "the setup of after()", since: performance.now() };
		const startTime = Date.now();
		// A hook that never comes must leave time for the other steps
		const limit = Number.isFinite(cleanup.remaining) ? Math.round(cleanup.remaining / 2) : undefined;
		const onLimit = () => new Error(`the setup of after() did not end within ${limit} ms`);
		const deadline = new Deadline(limit, onLimit, cleanup.signal);
		await Promise.all(
			[...this.openHooks].map(([step, registration]) => this.awaitHook(step, deadline, () => registration, startTime))
		);
		const steps = this.steps.slice(this.cleanupFrom);
		const components = [...new Set(steps.map((step) => step.component))];
		const outcomes = this.prepare(components).map(async (work, index) => {
			work.catch(() => {});
			try {
				await deadline.race(() => work);
			} catch (error) {
				// Without a hook the first action of the component finds the same error
				const step = steps.find((step) => step.component === components[index] && this.hooks.has(step));
				if (step) this.fail(step, error, startTime);
			}
		});
		await Promise.all(outcomes);
		deadline.end();
	}

	private wait<T>(deadline: Deadline, work: () => Promise<T>): Promise<T> {
		const { waitLimit } = this.options;
		return waitLimit ? waitLimit.race(() => deadline.race(work)) : deadline.race(work);
	}

	/** Run no step but those of after(), because of an error outside of the steps */
	abandon(error: unknown): void {
		this.setupError ??= error;
		this.failed = true;
	}

	/** Whether a step or the setup has failed */
	get hasFailed(): boolean {
		return this.failed;
	}

	/** Phase 2 */
	async execute(): Promise<void> {
		if (this.options.phase === "stop") this.earlier = new Set(this.running);
		for (const [index, step] of this.steps.entries()) {
			if (index === this.cleanupFrom) {
				await this.options.beforeCleanup?.();
				this.earlier = new Set(this.running);
				await this.prepareCleanup();
			}
			const isCleanup = index >= this.cleanupFrom;
			const isOver = isCleanup ? this.cleanup?.signal.aborted && index > this.cleanupFrom : this.isAbandoned;
			const registration = this.outcomes.get(step);
			if (registration) {
				this.options.onStepStart?.({ ...describeStep(step, index), startTime: registration.startTime }, index);
				this.options.onStepComplete?.(registration, index);
			} else if (!isOver) {
				await this.executeStep(step, index);
				if (!isCleanup) await this.tellFailed();
			}
		}
		await this.tellFailed();
	}

	private async tellFailed(): Promise<void> {
		if (this.failed && !this.options.abortSignal?.aborted) await this.options.onFailed?.();
	}

	private get isAbandoned(): boolean {
		return this.failed && (this.options.failFast !== false || this.main.signal.aborted);
	}

	private async executeStep(step: Step, index: number): Promise<void> {
		const startTime = Date.now();
		const deadline = this.deadlineOf(step);
		this.activity = { name: stepName(step), since: performance.now(), step };
		this.options.onStepStart?.({ ...describeStep(step, index), startTime }, index);
		try {
			await this.wait(deadline, () =>
				this.inContext(this.nameWithNumber(step), () =>
					step.component.executeStep(step, { signal: deadline.signal, steps: this.steps })
				)
			);
			this.finish(step, startTime, { status: "passed", passed: true });
		} catch (error) {
			this.fail(step, error, startTime);
		}
		const result = this.outcomes.get(step);
		if (result) this.options.onStepComplete?.(result, index);
	}

	private fail(step: Step, reason: unknown, startTime: number): void {
		const { failure, error } = describeError(reason, this.placeOf(step));
		this.failed = true;
		this.finish(step, startTime, { status: failure.status, passed: false, error, failure });
	}

	private finish(
		step: Step,
		startTime: number,
		outcome: Pick<StepExecutionResult, "status" | "passed" | "error" | "failure">
	): void {
		const endTime = Date.now();
		const timing = { startTime, endTime, duration: endTime - startTime };
		this.outcomes.set(step, { step: toStepInfo(step), ...outcome, ...timing });
	}

	placeOf(step: Step): TestPlace {
		const { component } = step;
		return {
			testCase: this.options.name,
			step: this.numbers.get(step),
			steps: this.steps.length,
			stepName: stepName(step),
			componentType: component.kind,
			component: component.name,
			sourceLocation: this.options.locate?.(step),
		};
	}

	/** One for each step, with the metadata that the components have noted until now */
	get results(): StepExecutionResult[] {
		const now = Date.now();
		return this.steps.map((step): StepExecutionResult => {
			const outcome = this.outcomes.get(step);
			if (outcome) return { ...outcome, step: toStepInfo(step) };
			return {
				step: toStepInfo(step),
				status: "skipped",
				passed: false,
				duration: 0,
				startTime: now,
				endTime: now,
			};
		});
	}

	/**
	 * Wait for handlers that still run, because they may find an error, and for requests without a step that waits
	 * for the response: `end()` aborts them. When the time of the main steps is over, only for those of the cleanup.
	 */
	async drain(): Promise<void> {
		const isOver = this.main.signal.aborted;
		if (isOver && !this.cleanup) return;
		const ignored = isOver || this.options.phase === "stop" ? this.earlier : new Set();
		let endsAt = performance.now() + Math.min(DRAIN_LIMIT, (this.cleanup ?? this.main).remaining);
		const { abortSignal } = this.options;
		const stillRunning = () => this.running.filter((work) => !ignored.has(work));
		if (stillRunning().length === 0) return;
		// After an earlier cancel only the cleanup is left, with a time of its own
		const cancel = new Deadline(undefined, () => new Error("no limit"), abortSignal?.aborted ? undefined : abortSignal);
		for (;;) {
			const running = stillRunning();
			const left = endsAt - performance.now();
			if (running.length === 0 || left <= 0) return cancel.end();
			const ended = () => Promise.allSettled(running);
			// After the cancel only for what ends because of it, and then tells what it was
			const work = this.leftFor === undefined ? cancel.race(ended) : ended();
			await withLimit(work, left, () => new Error("still running")).catch(() => {
				if (!cancel.signal.aborted || this.leftFor !== undefined) return;
				this.leftFor = cancel.signal.reason;
				endsAt = Math.min(endsAt, performance.now() + CANCEL_LIMIT);
			});
			// The component gets the result a little later
			await setImmediate();
		}
	}

	/** Handlers, and requests without a step that waits for the response */
	private get running(): Array<Promise<unknown>> {
		const { components, common, testCaseId } = this.options;
		const watched = [...this.watch.running, ...(common?.running ?? [])].map(({ done }) => done);
		const all = new Set([...(components?.() ?? []), ...this.components]);
		return [...watched, ...[...all].flatMap((component) => component.runningHandlers?.(testCaseId) ?? [])];
	}

	/** The steps are over, but their hooks work on without a time limit until `end()` */
	keepHooks(): void {
		this.main.release();
	}

	/** Abort the signals. No handler of these steps starts after that. */
	end(): void {
		this.main.end();
		this.cleanup?.end();
	}

	private isCleanup(step: Step): boolean {
		return (this.numbers.get(step) ?? 0) > this.cleanupFrom;
	}

	private deadlineOf(step: Step): Deadline {
		return (this.isCleanup(step) && this.cleanup) || this.main;
	}

	private startDeadline(outer?: AbortSignal): Deadline {
		const { timeout } = this.options;
		return new Deadline(patience(timeout), () => this.timeoutError(timeout), outer);
	}

	/** For steps that clean up: a cancel does not end them, but gives them less time */
	private startCleanup(): Deadline {
		const { timeout, stopTimeout = DEFAULT_STOP_TIMEOUT, abortSignal } = this.options;
		const deadline = this.startDeadline();
		const limit = limitAfterCancel(timeout, stopTimeout);
		if (abortSignal) deadline.shortenAfter(abortSignal, limit, () => this.timeoutError(limit));
		return deadline;
	}

	private inContext<T>(place: string, run: () => T): T {
		const { scenario } = this.options;
		return scenario ? runInContext({ scenario, place }, run) : run();
	}

	private timeoutError(timeout: number | undefined): TimeoutError {
		const { name, phase } = this.options;
		const { name: activity, since, step } = this.activity;
		const [hook] = this.pendingHooks;
		const wait = step?.component.describeWait?.(step, this.steps);
		const functions = [...this.watch.running, ...(this.options.common?.running ?? [])].map(
			({ step: owner, handler }) => `the function given to ${handler}() of ${this.nameWithNumber(owner)}`
		);
		// A mock that calls itself without an end runs many times at once
		const waitingFor = [...new Set(functions), wait?.awaited].filter(Boolean).join(", ");
		const arrived = wait?.arrived && `Arrived instead: ${wait.arrived}`;
		const nearest = wait?.nearest && `Nearest hook: ${wait.nearest}`;
		return createError("ERR_TEST_TIMEOUT", {
			...wait,
			testCase: name ?? `${phase}()`,
			timeout,
			step: hook ? `the registration of ${stepName(hook)}` : activity,
			elapsed: Math.round(performance.now() - since),
			pending: [waitingFor, arrived, nearest, ...this.loads()].filter(Boolean).join("\n  "),
		});
	}

	/** Many requests at once hint at a loop */
	private loads(): string[] {
		return [...(this.options.components?.() ?? this.components)].flatMap((component) => {
			const load = component.describeLoad?.();
			return load ? [`${component.kind} "${component.name}": ${load}`] : [];
		});
	}

	private nameWithNumber(step: Step): string {
		const number = this.numbers.get(step);
		return number === undefined ? `${stepName(step)} in init()` : `step ${number} ${stepName(step)}`;
	}
}

/**
 * Extract step info for execution results.
 * Pure data - no action function.
 */
function toStepInfo(step: Step): StepInfo {
	return {
		type: step.type,
		componentName: step.component.name,
		description: step.description,
		messageType: stepOperation(step),
		metadata: step.metadata,
	};
}

/**
 * The type of a step for a reporter. A component of the user works also when it has not declared its types
 * in `CustomStepTypes`: a reporter gets the name then, but cannot compare with it.
 */
function reportedType(type: string): StepType;
function reportedType(type: string): string {
	return type;
}

function describeStep(step: Step, index: number): Omit<TestStepStart, "startTime"> {
	const { type, componentName, description, messageType } = toStepInfo(step);
	return {
		stepNumber: index + 1,
		type: reportedType(type),
		description: description || type,
		componentName,
		messageType,
	};
}

/**
 * Convert StepExecutionResult to TestStepResult for reporting.
 *
 * Lifts `assertions` out of `metadata` (where component-level `case "assert":`
 * records via the shared `recordAssertion` helper) into the typed
 * `TestStepResult.assertions` slot. The same data is not stored twice — the
 * `assertions` key is dropped from the projected `metadata`.
 */
export function toTestStepResult(result: StepExecutionResult, index: number): TestStepResult {
	const { metadata, assertions } = splitMetadataAssertions(result.step.metadata);
	return {
		stepNumber: index + 1,
		type: reportedType(result.step.type),
		description: result.step.description || result.step.type,
		componentName: result.step.componentName,
		messageType: result.step.messageType,
		status: statusOf(result),
		passed: result.passed,
		duration: result.duration,
		startTime: result.startTime,
		endTime: result.endTime,
		error: result.error && errorText(result.error),
		stackTrace: result.error?.stack,
		metadata: redactValue(metadata) as typeof metadata,
		assertions: assertions?.map(redactAssertion),
	};
}

/** Hides both values together, so that a secret that is not the expected one has its mark */
function redactAssertion({ expected, actual, ...rest }: AssertionResult): AssertionResult {
	const result = redactValue(rest) as AssertionResult;
	return expected === undefined && actual === undefined ? result : { ...result, ...redactPair(expected, actual) };
}

function statusOf({ status, passed }: StepExecutionResult): TestStepStatus {
	return status ?? (passed ? "passed" : "broken");
}

/**
 * Split a step's metadata bag into the typed `assertions[]` slot and the
 * remaining metadata. Returns `metadata: undefined` when the remaining bag
 * is empty so downstream code does not see empty objects.
 */
export function splitMetadataAssertions(source: Step["metadata"]): {
	metadata: StepMetadata | undefined;
	assertions: AssertionResult[] | undefined;
} {
	if (!source) {
		return { metadata: undefined, assertions: undefined };
	}
	const { assertions, ...rest } = source;
	const metadata = Object.keys(rest).length > 0 ? rest : undefined;
	return { metadata, assertions };
}

/**
 * Create step execution result summary
 */
export function summarizeStepResults(results: StepExecutionResult[]): {
	passed: number;
	failed: number;
	skipped: number;
	total: number;
	duration: number;
	allPassed: boolean;
} {
	const count = (...wanted: TestStepStatus[]) => results.filter((r) => wanted.includes(statusOf(r))).length;
	const failed = count("failed", "broken");
	return {
		passed: count("passed"),
		failed,
		skipped: count("skipped"),
		total: results.length,
		duration: results.reduce((sum, r) => sum + r.duration, 0),
		allPassed: failed === 0,
	};
}
