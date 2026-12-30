/**
 * Base Component - Abstract base class for all test components.
 *
 * Three-phase execution model:
 * 1. registerHook(step) - Register hooks before execution
 * 2. executeStep(step) - Execute each step
 * 3. clearHooks() - Cleanup after execution
 */

import { createError } from "../../errors/create-error";
import type { ErrorDetails } from "../../errors/render";
import { describeValue } from "../../errors/shorten";
import { UsageError } from "../../errors/testurio-error";
import { patience } from "../../execution/time-limit";
import { CONTRACT, VERSION } from "../../extend/version";
import { createDeferred, generateId } from "../../utils";
import type { SchemaLike } from "../../validation";
import { ArgumentCheck, describeComponent } from "./arguments";
import { runAssertion } from "./assertion-runner";
import type {
	Component,
	ComponentRole,
	ComponentState,
	ITestCaseContext,
	Lifetime,
	UnhandledError,
} from "./base.types";
import { sleep, untilAborted } from "./base.utils";
import { checkComponentName } from "./component-options";
import { isKept } from "./component-roles";
import type { Dispatch, DispatchOptions, HookDecision, HookOutcome, StepContext } from "./dispatch.types";
import { CHANGES, isAnswer } from "./handler-types";
import type { Hook } from "./hook.types";
import { HookIndex, type HookMatcher } from "./hook-index";
import { validatePayload } from "./payload-validation";
import { type Handler, resolveValue, type Step, type ValueOrFactory } from "./step.types";
import { callUser, functionError, functionOf, readThrown } from "./user-function";
import { ArrivalLog, describeAwaited, describeWait, shownOperation, stepLabel, stepOperation } from "./wait-message";
import { isStrict } from "./wait-options";

/** Type of a protocol message; undefined when the component matches something else */
export function messageTypeOf(message: unknown): string | undefined {
	if (typeof message !== "object" || message === null || !("type" in message)) return undefined;
	return typeof message.type === "string" ? message.type : undefined;
}

interface ChainOptions {
	observe?: boolean;
	end?: AbortSignal;
	cut?: boolean;
}

export abstract class BaseComponent<TStepBuilder = unknown> implements Component<TStepBuilder> {
	readonly name: string;
	/** For test.use() and scenario() */
	readonly "~testurio": {
		readonly contract: number;
		readonly version: string;
		readonly type: "class";
		readonly steps?: TStepBuilder;
	} = { contract: CONTRACT, version: VERSION, type: "class" };
	protected state: ComponentState = "created";
	protected readonly hooks = new HookIndex();
	/**
	 * Whether a message belongs to one test case only, so that hooks of two of them that match it are
	 * a mistake of the test. Set by servers.
	 */
	protected readonly exclusiveHooks: boolean = false;
	/**
	 * v5.5 — entries carry an optional `testCaseId` so per-TC components can
	 * attribute errors to the originating TC. Single-arg `trackUnhandledError`
	 * calls store `testCaseId: undefined` (scenario-level error).
	 */
	protected unhandledErrors: UnhandledError[] = [];
	/** Counts the scenarios of a kept component: its work of an earlier one concerns no later one */
	protected era = 0;
	/** Aborted at the end of a test case, or at the end of the scenario for init() (undefined) */
	private readonly ends = new Map<string | undefined, AbortController>();
	/** What arrived during each test case, for the text of a timeout */
	private readonly arrived = new Map<string | undefined, ArrivalLog>();

	/** For the order in which the scenario starts and stops its components */
	readonly role?: ComponentRole;

	/** When the component stops, "scenario" when it is not set */
	readonly lifetime?: Lifetime;

	/** Test cases that have started and whose hooks are not cleared yet */
	protected readonly runningTestCases = new Set<string>();
	/** Handlers that have not ended yet, by test case. These promises never reject. */
	private readonly running = new Map<string | undefined, Set<Promise<unknown>>>();

	constructor(name: string) {
		checkComponentName(new.target.name, name);
		this.name = name;
	}

	/** Name of the class that the user wrote, for messages */
	get kind(): string {
		return this.constructor.name;
	}

	// =========================================================================
	// Abstract Methods - Must be implemented by subclasses
	// =========================================================================

	/**
	 * Create step builder for this component.
	 * Called by TestCaseBuilder.use() to get typed builder API.
	 *
	 * Implementation: Return new XxxStepBuilder(context, this)
	 */
	abstract createStepBuilder(context: ITestCaseContext): TStepBuilder;

	/**
	 * Execute a step based on its mode.
	 *
	 * Implementation should handle step.mode:
	 * - "action": Execute the action (send request, publish message, etc.)
	 * - "hook": Usually no-op (hook already registered in Phase 1)
	 * - "wait": Wait for hook to be triggered, then execute handlers
	 */
	abstract executeStep(step: Step, context?: StepContext): Promise<void>;

	/**
	 * Create a matcher function for hook registration.
	 * Called by registerHook() to create hook.isMatch predicate.
	 *
	 * Implementation: Return a function that tests if incoming message
	 * matches the step's criteria (messageType, traceId, custom matcher, etc.)
	 */
	protected abstract createHookMatcher(step: Step): (message: unknown) => boolean;

	/**
	 * Execute a single handler.
	 *
	 * Implementation should switch on handler.type and execute accordingly.
	 * Common handler types: assert, transform, delay, drop, mockResponse, proxy
	 *
	 * The owning `step` is threaded through so handler implementations can
	 * surface per-step state (e.g. `case "assert":` calls `recordAssertion(step, …)`
	 * for per-step assertion rendering in the Allure report).
	 *
	 * @returns New value to chain, undefined to keep the current one (see `executeHandlers`)
	 */
	protected abstract executeHandler<TContext = unknown>(
		handler: Handler,
		step: Step,
		payload: unknown,
		context?: TContext
	): Promise<unknown>;

	/**
	 * Start the component (connect, listen, etc.)
	 * Called by start() after state validation.
	 */
	protected abstract doStart(): Promise<void>;

	/**
	 * Stop the component (disconnect, close, cleanup).
	 * Called by stop() after state validation.
	 */
	protected abstract doStop(): Promise<void>;

	// =========================================================================
	// State
	// =========================================================================

	getState(): ComponentState {
		return this.state;
	}

	isStarted(): boolean {
		return this.state === "started";
	}

	isStopped(): boolean {
		return this.state === "stopped";
	}

	// =========================================================================
	// Error Tracking
	// =========================================================================

	/**
	 * Track an unhandled error.
	 *
	 * **v5.5 widening (task 037)**: optional `testCaseId` so per-TC components
	 * (e.g. `Subscriber` under per-test-case isolation) can attribute adapter
	 * errors to the originating TC. Callers that omit `testCaseId` retain
	 * today's scenario-level semantics.
	 *
	 * @param error - The error to record
	 * @param testCaseId - Optional originating test case id (scenario-level when omitted)
	 * @param era - The `era` in which the work has begun that failed
	 */
	protected trackUnhandledError(error: Error, testCaseId?: string, era = this.era): void {
		if (era !== this.era) return;
		const isKnown = this.unhandledErrors.some((entry) => entry.error === error && entry.testCaseId === testCaseId);
		if (!isKnown) this.unhandledErrors.push({ error, testCaseId });
	}

	/** What a hook finds after the end of its scenario concerns nobody: a kept component runs on */
	protected trackHookError(error: Error, hook: Hook | undefined): void {
		if (hook?.end?.aborted && isKept(this)) return;
		this.trackUnhandledError(error, hook?.testCaseId);
	}

	getUnhandledErrors(): Error[] {
		return this.unhandledErrors.map((entry) => entry.error);
	}

	/**
	 * Get unhandled errors with their originating test case id (if any).
	 * v5.5 — used by `TestScenario` to attribute per-TC errors to the right TC.
	 */
	getUnhandledErrorEntries(): ReadonlyArray<UnhandledError> {
		return [...this.unhandledErrors];
	}

	/**
	 * Clear tracked unhandled errors.
	 *
	 * @param testCaseId - The test case that starts: its own errors are cleared. An error without a
	 *   test case may belong to every one that is running, so it stays while there is another one.
	 *   Omit to clear all, also what work that runs now will report later.
	 */
	clearUnhandledErrors(testCaseId?: string): void {
		if (testCaseId === undefined) {
			this.unhandledErrors = [];
			this.era++;
			return;
		}
		this.runningTestCases.delete(testCaseId);
		const keepsCommon = this.runningTestCases.size > 0;
		this.runningTestCases.add(testCaseId);
		this.unhandledErrors = this.unhandledErrors.filter((entry) =>
			entry.testCaseId === undefined ? keepsCommon : entry.testCaseId !== testCaseId
		);
	}

	// =========================================================================
	// Phase 1: Hook Registration
	// =========================================================================

	/**
	 * Register a hook for a step.
	 * @param step - The step to create a hook for
	 * @param withPending - If true, creates a pending Deferred for wait steps
	 */
	async registerHook(step: Step, withPending?: boolean): Promise<Hook> {
		const isMatch: HookMatcher = this.createHookMatcher(step);
		if (!this.ends.has(step.testCaseId)) this.ends.set(step.testCaseId, new AbortController());
		const hook: Hook = {
			id: generateId("hook_"),
			stepId: step.id,
			testCaseId: step.testCaseId,
			isMatch,
			messageTypes: isMatch.messageTypes,
			typePrefix: isMatch.typePrefix,
			answerKey: this.exclusiveHooks && step.testCaseId !== undefined ? answerKey(step) : undefined,
			step: step,
			persistent: step.testCaseId === undefined,
			pending: withPending ? createDeferred() : undefined,
			end: this.endOf(step.testCaseId),
		};
		this.checkOverlap(hook);
		this.hooks.add(hook);
		return hook;
	}

	/** Aborted when this test case ends; undefined stands for init() */
	protected endOf(testCaseId: string | undefined): AbortSignal | undefined {
		return this.ends.get(testCaseId)?.signal;
	}

	/** Two test cases that answer every message of one type can never run in parallel */
	private checkOverlap(hook: Hook): void {
		// All hooks with one key belong to one test case, because the others are refused here
		const other = hook.answerKey === undefined ? undefined : this.hooks.byAnswerKey(hook.answerKey);
		if (!other || other.testCaseId === hook.testCaseId) return;
		const error = this.overlapError(other, hook, shownOperation(hook.step));
		this.trackUnhandledError(error, other.testCaseId);
		throw error;
	}

	private overlapError(first: Hook, second: Hook, operation: string | undefined): UsageError {
		const [stepA, stepB] = [first.step, second.step];
		return createError("ERR_OVERLAPPING_MOCK", {
			...this.place(),
			testCaseA: stepA.testCaseName ?? first.testCaseId,
			testCaseB: stepB.testCaseName ?? second.testCaseId,
			kind: /request/i.test(stepA.type) ? "request" : "message",
			operation,
			stepA: stepLabel(stepA),
			stepB: stepLabel(stepB),
		});
	}

	/** The component in the details of an error */
	protected place(): ErrorDetails {
		return { component: this.name, componentType: this.kind };
	}

	// =========================================================================
	// Phase 3: Cleanup
	// =========================================================================

	/**
	 * Clear hooks.
	 * @param testCaseId - If provided, clears only non-persistent hooks for this testCaseId.
	 *                     If empty, clears all hooks.
	 */
	/**
	 * v5.2 — return type widened to `void | Promise<void>` so per-TC components
	 * can override with an async teardown body (e.g. `Subscriber` awaiting
	 * per-TC adapter close). Base class remains synchronous.
	 */
	clearHooks(testCaseId?: string): void | Promise<void> {
		for (const [id, end] of this.ends) {
			if (testCaseId && id !== testCaseId) continue;
			end.abort();
			this.ends.delete(id);
		}
		if (testCaseId) {
			this.hooks.removeTestCase(testCaseId);
			this.arrived.delete(testCaseId);
			this.runningTestCases.delete(testCaseId);
		} else {
			this.hooks.clear();
			this.arrived.clear();
			this.runningTestCases.clear();
		}
	}

	getAllHooks(): Hook[] {
		return [...this.hooks];
	}

	getHookById(id: string): Hook | undefined {
		return this.hooks.byId(id);
	}

	// =========================================================================
	// Handler Execution
	// =========================================================================

	/**
	 * Run the handlers of a step, each with the result of the one before it.
	 *
	 * An answer or a drop ends the chain. `transform()` may return any value, also null and undefined;
	 * undefined from every other handler keeps the current value.
	 *
	 * @param options.observe - Another hook decides about the message: end before an answer or a drop
	 * @param options.end - When its scenario or test case ends, an error counts as no decision
	 * @param options.cut - Let the chain stop then. What it has changed counts, and so does a drop() after it.
	 */
	protected executeHandlers<TMessage, TContext = unknown>(
		step: Step,
		message: TMessage,
		context?: TContext,
		options: ChainOptions = {}
	): Promise<HookDecision<TMessage>> {
		return this.trackRunning(step.testCaseId, this.runChain(step, message, context, options));
	}

	private async runChain<TMessage, TContext>(
		step: Step,
		message: TMessage,
		context: TContext | undefined,
		{ observe, end, cut }: ChainOptions
	): Promise<HookDecision<TMessage>> {
		let current: unknown = message;
		let changed = false;
		let isOver = false;

		for (const handler of step.handlers) {
			const answers = isAnswer(handler);
			if (observe && (answers || handler.type === "drop")) break;
			if (handler.type === "drop") return { decision: "drop" };
			// Only a drop() still counts, and nobody waits for a delay()
			if (isOver || (end?.aborted && (cut || handler.type === "delay"))) continue;

			let result: unknown;
			try {
				const work = this.executeHandler(handler, step, current, context);
				// An answer may be on its way, so its handler looks at the end itself
				const outcome = await untilAborted(work, cut && !answers ? end : undefined);
				if (!outcome) continue;
				result = outcome.value;
			} catch (error) {
				if (!end?.aborted) throw error;
				isOver = true;
				continue;
			}
			if (answers) return { decision: "answer", answer: result };
			if (result !== undefined || handler.type === "transform") {
				changed = true;
				current = result;
			}
		}

		return changed ? { decision: "forward", message: current as TMessage } : { decision: "none", message };
	}

	/** Let the test case wait for this work at its end */
	protected trackRunning<T>(testCaseId: string | undefined, work: Promise<T>): Promise<T> {
		const all = this.running.get(testCaseId) ?? new Set();
		this.running.set(testCaseId, all);
		const settled: Promise<unknown> = work
			.catch(() => {})
			.finally(() => {
				all.delete(settled);
				if (all.size === 0 && this.running.get(testCaseId) === all) this.running.delete(testCaseId);
			});
		all.add(settled);
		return work;
	}

	runningHandlers(testCaseId?: string): ReadonlyArray<Promise<unknown>> {
		return [...(this.running.get(testCaseId) ?? [])];
	}

	/**
	 * Handlers that work the same in every component. Those of one component come first in its `executeHandler()`.
	 *
	 * @param signal - Ends a delay, when nobody waits for the message any more
	 */
	protected async executeCommonHandler(
		handler: Handler,
		step: Step,
		payload: unknown,
		signal?: AbortSignal
	): Promise<unknown> {
		const params = handler.params as Record<string, unknown>;

		switch (handler.type) {
			case "assert":
				return runAssertion(step, handler, payload);

			case "transform":
			case "proxy": {
				const transform = params.handler as ((payload: unknown) => unknown) | undefined;
				return transform && this.callUser(step, handler.type, () => transform(payload));
			}

			case "delay": {
				const ms = params.ms as number | (() => number);
				await sleep(typeof ms === "function" ? await this.callUser(step, "delay", ms) : ms, signal);
				return undefined;
			}

			case "validate": {
				const { schema, lookupKey, lookupDirection } = params as {
					schema?: SchemaLike;
					lookupKey: string;
					lookupDirection: string;
				};
				await validatePayload(payload, {
					place: { ...this.place(), operation: lookupKey, direction: lookupDirection },
					schema: schema ?? this.lookupSchema(lookupKey, lookupDirection),
					known: this.schemaNames(lookupDirection),
					isStep: true,
				});
				return undefined;
			}

			default:
				return undefined;
		}
	}

	/** Call a function of the user that belongs to a step, for example its payload factory */
	protected callUser<T>(step: Step, name: string, run: () => T | Promise<T>): Promise<T> {
		return callUser(run, functionOf(step, name));
	}

	/** The value of a step, or what its factory returns. `name` tells which one of the step it is. */
	protected async resolve<T>(step: Step, value: ValueOrFactory<T>, name = "factory"): Promise<T> {
		return typeof value === "function" ? this.callUser(step, name, () => resolveValue(value)) : value;
	}

	/** Registered schema of an operation; a component with schemas overrides it */
	lookupSchema(_operation: string, _direction: string): SchemaLike | undefined {
		return undefined;
	}

	/** Operations with a schema for this direction, for messages */
	protected schemaNames(_direction: string): string[] {
		return [];
	}

	/**
	 * Run the chains of all hooks of a dispatched message, in their order and each from the original message.
	 *
	 * An error of an observer belongs to its test case and does not stop the others; an error of the
	 * deciding hook is thrown when all have run. A wait gets the message, and its step runs the handlers,
	 * unless the wait decides or `runWait` is set. The result tells whether one of them has failed.
	 *
	 * @param options.viewOf - The form in which a hook gets the message. Default: the message itself
	 */
	protected async runHooks<TMessage, TContext = unknown>(
		{ hooks, deciding }: Dispatch,
		message: TMessage,
		options: { context?: TContext; runWait?: boolean; cut?: boolean; viewOf?: (hook: Hook) => TMessage } = {}
	): Promise<HookOutcome<TMessage>> {
		let result: HookDecision<TMessage> = { decision: "none", message };
		let failed = false;
		let failure: { error: unknown } | undefined;

		for (const hook of hooks) {
			const decides = hook === deciding;
			const chain = { observe: !decides, end: isKept(this) ? hook.end : undefined, cut: options.cut };
			const seen = options.viewOf ? options.viewOf(hook) : message;
			try {
				if (!hook.pending || decides || options.runWait) {
					const decision = await this.executeHandlers(hook.step, seen, options.context, chain);
					if (decides) result = decision;
				}
				this.resolveHook(hook, seen);
			} catch (reason) {
				failed = true;
				const error = reason instanceof Error ? reason : this.thrownValue(hook, reason);
				if (hook.pending) this.failWait(hook, error);
				else if (!decides) this.trackHookError(error, hook);
				if (decides) failure = { error };
			}
		}

		if (failure) throw failure.error;
		return failed ? { ...result, failed } : result;
	}

	/** Something that is no Error was thrown */
	private thrownValue(hook: Hook, value: unknown): Error {
		return functionError(value, { component: this.name, componentType: this.kind, function: stepLabel(hook.step) });
	}

	// =========================================================================
	// Hook Utilities
	// =========================================================================

	/**
	 * Choose the hooks that get a message.
	 *
	 * All matching `on...` hooks get it, and the first matching wait step that is still open. One of
	 * them decides: the first with an answer, a drop or, in a proxy, a transform. Hooks of the test case
	 * come before hooks of init(), so that a test case can replace a common mock.
	 */
	protected dispatch(message: unknown, options: DispatchOptions = {}): Dispatch {
		const { testCaseId, exclusive = this.exclusiveHooks, proxy = false, isForAll = false, accepts } = options;
		const type = messageTypeOf(message);
		const own: Hook[] = [];
		const common: Hook[] = [];
		for (const hook of this.hooks.candidates(type, testCaseId)) {
			if (hook.resolved || hook.taken || (accepts && !accepts(hook)) || !this.matches(hook, message)) continue;
			(hook.persistent ? common : own).push(hook);
		}

		const other = exclusive && own.find((hook) => hook.testCaseId !== own[0].testCaseId);
		if (other) return { hooks: [], observers: [], overlap: this.reportOverlap(own, other, type) };

		const matching = [...own, ...common];
		const [wait, ...others] = matching.filter((hook) => hook.pending);
		const waits = [wait];
		for (const hook of isForAll ? others : [])
			if (!waits.some(({ testCaseId: id }) => id === hook.testCaseId)) waits.push(hook);
		const hooks = matching.filter((hook) => !hook.pending || waits.includes(hook));
		for (const hook of hooks) hook.callCount = (hook.callCount ?? 0) + 1;
		if (type !== undefined) {
			this.noteArrival(type, testCaseId ?? own[0]?.testCaseId, payloadOf(message), options.names);
		}
		if (wait) for (const hook of waits) this.noteTaken(hook, type, options.arrivedAt);

		const deciding = hooks.find((hook) => canDecide(hook, proxy));
		const observers = hooks.filter((hook) => hook !== deciding && !hook.pending);
		return { hooks, deciding, observers, wait };
	}

	private reportOverlap(hooks: readonly Hook[], other: Hook, operation: string | undefined): UsageError {
		const error = this.overlapError(hooks[0], other, operation);
		for (const testCaseId of new Set(hooks.map((hook) => hook.testCaseId))) {
			this.trackUnhandledError(error, testCaseId);
		}
		for (const hook of hooks) {
			if (hook.pending) this.rejectHook(hook, error);
		}
		return error;
	}

	/** Ask the matcher of a hook. See `acceptedBy()`. */
	protected matches(hook: Hook, message: unknown): boolean {
		return this.acceptedBy(hook, hook.isMatch, message);
	}

	/**
	 * Ask a matcher of the user. An error in it means no match. It is reported as an error of the test
	 * case, and kept for the message of a timeout.
	 */
	protected acceptedBy<T>(hook: Hook, matcher: (value: T) => unknown, value: T): boolean {
		let result: unknown;
		try {
			result = matcher(value);
		} catch (error) {
			this.noteMatcherError(hook, error, value);
			return false;
		}
		if (!(result instanceof Promise)) return Boolean(result);

		result.catch(() => {});
		const check = new ArgumentCheck(this, hook.step.type);
		this.noteMatcherError(hook, check.invalid("matcher", "synchronous", result, "matchers are synchronous."), value);
		return false;
	}

	private noteMatcherError(hook: Hook, error: unknown, message: unknown): void {
		if (hook.matcherError) return;
		const { name, text } = readThrown(error);
		hook.matcherError = { error, reason: error instanceof Error ? `${name}: ${text}` : text, message };
		this.trackUnhandledError(this.describeMatcherError(hook.step, hook.matcherError), hook.testCaseId);
	}

	protected removeHook(hookId: string): void {
		const hook = this.hooks.byId(hookId);
		if (hook) this.hooks.remove(hook);
	}

	// =========================================================================
	// Unified Wait Pattern
	// =========================================================================

	/**
	 * Resolve a hook's pending with a value.
	 * Marks the hook as resolved so it's skipped in future matching.
	 * Note: Does NOT remove the hook - cleanup happens after step execution.
	 *
	 * @param arrivedAt - When the value arrived, if it had to wait since then
	 */
	protected resolveHook(hook: Hook, value: unknown, arrivedAt?: number): void {
		if (hook.pending) {
			hook.pending.resolve(value);
			hook.resolved = true;
			this.noteTaken(hook, stepOperation(hook.step), arrivedAt);
		}
	}

	/** What arrived for a wait is wrong. When its step does not run any more, the test case tells the error. */
	protected failWait(hook: Hook, error: Error): void {
		this.rejectHook(hook, error);
		this.trackHookError(error, hook);
	}

	/**
	 * Reject a hook's pending with an error.
	 * A non-persistent hook gets no further message, but stays until its step has read the error.
	 */
	protected rejectHook(hook: Hook, error: Error): void {
		if (hook.pending) {
			// Mark the rejection as observed BEFORE triggering it. If no awaiter
			// ever attaches (e.g. SyncClient retry exhaustion under failFast skips
			// the onResponse step), this no-op handler prevents Node from
			// escalating the orphan reject to unhandledRejection. The original
			// promise still propagates the error to any `await hook.pending.promise`
			// chain (.catch returns a new promise; the source promise keeps its
			// rejection state).
			hook.pending.promise.catch(() => {});
			hook.pending.reject(error);
		}
		if (!hook.persistent) {
			this.hooks.retire(hook);
		}
	}

	/**
	 * Await a hook's pending with timeout. What arrived before counts, unless the step has `strictOrder`.
	 * Returns the resolved value or throws on timeout, and at once when the test case ends.
	 */
	protected async awaitHook(hook: Hook, timeout: number, { signal, steps }: StepContext = {}): Promise<unknown> {
		const { pending } = hook;
		if (!pending) {
			throw this.internalError(`${stepLabel(hook.step)} cannot wait`);
		}
		signal?.throwIfAborted();
		const startedAt = performance.now();
		const checkOrder = () => {
			const { takenAt } = hook;
			if (!isStrict(hook.step) || takenAt === undefined || takenAt >= startedAt) return;
			throw this.strictOrderError(hook.step, startedAt - takenAt);
		};
		// What its handlers have found says more
		if (hook.taken) await Promise.race([pending.promise, (async () => checkOrder())()]);

		let timer: ReturnType<typeof setTimeout> | undefined;
		let onAbort: (() => void) | undefined;
		const ended = new Promise<never>((_, reject) => {
			const limit = patience(timeout);
			if (limit !== undefined) timer = setTimeout(() => reject(this.waitTimeout(hook, timeout, steps)), limit);
			onAbort = () => reject(signal?.reason);
			signal?.addEventListener("abort", onAbort, { once: true });
		});

		try {
			const value = await Promise.race([pending.promise, ended]);
			// It may have arrived before, but behind others that were still in work
			checkOrder();
			return value;
		} finally {
			clearTimeout(timer);
			if (onAbort) signal?.removeEventListener("abort", onAbort);
		}
	}

	/** What a strict wait step was started for has happened before, by so many milliseconds */
	protected strictOrderError(step: Step, elapsed: number, hint = this.strictOrderHint(step)): UsageError {
		return createError("ERR_STRICT_ORDER", {
			...this.place(),
			awaited: describeAwaited(step),
			elapsed: Math.max(1, Math.round(elapsed)),
			method: step.type,
			hint,
		});
	}

	protected strictOrderHint({ type }: Step): string {
		return `remove strictOrder to accept it, or move ${type}() directly after the step that causes it.`;
	}

	private waitTimeout(hook: Hook, timeout: number, steps?: readonly Step[]): Error {
		const details = { ...this.place(), timeout, ...this.describeWait(hook.step, steps) };
		const cause = hook.matcherError && this.describeMatcherError(hook.step, hook.matcherError);
		return createError("ERR_WAIT_TIMEOUT", details, { cause });
	}

	private describeMatcherError(step: Step, { error, message }: NonNullable<Hook["matcherError"]>): Error {
		if (error instanceof UsageError) return error;
		const { name, text } = readThrown(error);
		const details = {
			...this.place(),
			hook: step.type,
			operation: shownOperation(step),
			errorName: name,
			reason: text,
			actual: describeValue(payloadOf(message)),
		};
		return createError("ERR_MATCHER_THREW", details, { cause: error });
	}

	/**
	 * Remember a message that no hook took, to name it when a wait step runs out of time.
	 * Without a known test case it is noted for every one that waits for something.
	 */
	protected noteUnmatched(messageType: string, testCaseId?: string, payload?: unknown): void {
		this.noteArrival(messageType, testCaseId, payload);
	}

	protected noteArrival(
		type: string,
		testCaseId: string | undefined,
		payload: unknown,
		names?: readonly string[],
		label?: string
	): void {
		for (const id of testCaseId === undefined ? this.hooks.testCaseIds() : [testCaseId]) {
			let log = this.arrived.get(id);
			if (!log) {
				log = new ArrivalLog();
				this.arrived.set(id, log);
			}
			log.note(type, payload, names, label);
		}
	}

	/** @internal */
	describeWait(step: Step, steps: readonly Step[] = []): ErrorDetails | undefined {
		const hook = this.findHookByStepId(step.id);
		return (
			hook && describeWait(hook, this.arrived.get(hook.testCaseId), steps, this.waitHint(step), this.waitedNames(step))
		);
	}

	/** Under which names the log has what a step waits for, if not under that of its message */
	protected waitedNames(_step: Step): readonly string[] | undefined {
		return undefined;
	}

	/** What to do when the message of a wait did not arrive, if the component knows more than its name */
	protected waitHint(_step: Step): string | undefined {
		return undefined;
	}

	/** A wait step has got its message, no other one will reach it */
	protected noteTaken(hook: Hook, type: string | undefined, arrivedAt = performance.now()): void {
		hook.taken = true;
		hook.takenAt ??= arrivedAt;
		if (type !== undefined) this.arrived.get(hook.testCaseId)?.noteTaken(type, hook.step);
	}

	/** The hook of a wait step. It was registered before the first step ran. */
	protected hookOf(step: Step): Hook {
		const hook = this.findHookByStepId(step.id);
		if (!hook) throw this.internalError(`${stepLabel(step)} was not registered or has already ended`);
		return hook;
	}

	protected unknownStep(step: Step): Error {
		return this.internalError(`Unknown step type: ${step.type}`);
	}

	private internalError(reason: string): Error {
		return createError("ERR_INTERNAL", { owner: describeComponent(this), reason });
	}

	/**
	 * Find hook by step ID.
	 */
	protected findHookByStepId(stepId: string): Hook | undefined {
		return this.hooks.byStepId(stepId);
	}

	// =========================================================================
	// Lifecycle
	// =========================================================================

	async start(): Promise<void> {
		if (this.state !== "created" && this.state !== "stopped") {
			throw this.stateError("start");
		}

		this.state = "starting";

		try {
			await this.doStart();
			this.state = "started";
		} catch (error) {
			this.state = "error";
			throw error;
		}
	}

	async stop(): Promise<void> {
		if (this.state === "stopped") {
			return;
		}

		if (this.state !== "started" && this.state !== "error") {
			throw this.stateError("stop");
		}

		this.state = "stopping";

		try {
			await this.doStop();
			this.state = "stopped";
		} catch (error) {
			this.state = "error";
			throw error;
		}
	}

	private stateError(action: "start" | "stop"): Error {
		const reason = `Cannot ${action} component ${this.name} in state ${this.state}`;
		return createError(action === "start" ? "ERR_COMPONENT_START" : "ERR_COMPONENT_STOP", { ...this.place(), reason });
	}
}

function payloadOf(message: unknown): unknown {
	return typeof message === "object" && message !== null && "payload" in message ? message.payload : message;
}

function canDecide({ step }: Hook, proxy: boolean): boolean {
	return step.handlers.some(
		(handler) => handler.type === "drop" || isAnswer(handler) || (proxy && CHANGES.has(handler.type))
	);
}

/** The messages that a mock without a matcher answers; undefined for every other step */
export function answerKey(step: Step): string | undefined {
	if (!step.handlers.some(isAnswer)) return undefined;
	const operation = stepOperation(step);
	const { matcher, traceId, linkId, options, kind } = step.params as Record<string, unknown>;
	if (operation === undefined || matcher || traceId || linkId) return undefined;
	const { method, path } = Object(options);
	return JSON.stringify([operation, method, path, kind]);
}
