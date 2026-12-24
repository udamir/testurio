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
import type { UsageError } from "../../errors/testurio-error";
import { createDeferred, generateId } from "../../utils";
import type { Component, ComponentRole, ComponentState, ITestCaseContext, UnhandledError } from "./base.types";
import type { Dispatch, DispatchOptions, HookDecision, StepContext } from "./dispatch.types";
import type { Hook } from "./hook.types";
import { HookIndex, type HookMatcher } from "./hook-index";
import type { Handler, Step } from "./step.types";
import { ArrivalLog, describeWait, stepLabel, stepOperation } from "./wait-message";

/** Handlers that end a chain with an answer */
const ANSWERS = new Set(["mockResponse", "mockEvent"]);
/** Handlers whose result a proxy sends on */
const CHANGES = new Set(["transform", "proxy"]);

/** Type of a protocol message; undefined when the component matches something else */
export function messageTypeOf(message: unknown): string | undefined {
	if (typeof message !== "object" || message === null || !("type" in message)) return undefined;
	return typeof message.type === "string" ? message.type : undefined;
}

export abstract class BaseComponent<TStepBuilder = unknown> implements Component<TStepBuilder> {
	readonly name: string;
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
	/** What arrived during each test case, for the text of a timeout */
	private readonly arrived = new Map<string | undefined, ArrivalLog>();

	/** For the order in which the scenario starts and stops its components */
	readonly role?: ComponentRole;

	constructor(name: string) {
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
	 */
	protected trackUnhandledError(error: Error, testCaseId?: string): void {
		this.unhandledErrors.push({ error, testCaseId });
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
	 * @param testCaseId - When provided, only this test case's errors (and
	 *   scenario-level errors with no `testCaseId`) are cleared; errors owned by
	 *   other test cases are retained so parallel test cases don't wipe each
	 *   other's in-flight errors. Omit to clear all (scenario-level semantics).
	 */
	clearUnhandledErrors(testCaseId?: string): void {
		if (testCaseId === undefined) {
			this.unhandledErrors = [];
			return;
		}
		this.unhandledErrors = this.unhandledErrors.filter(
			(entry) => entry.testCaseId !== undefined && entry.testCaseId !== testCaseId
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
		const hook: Hook = {
			id: generateId("hook_"),
			stepId: step.id,
			testCaseId: step.testCaseId,
			isMatch,
			messageTypes: isMatch.messageTypes,
			step: step,
			persistent: step.testCaseId === undefined,
			pending: withPending ? createDeferred() : undefined,
		};
		if (this.exclusiveHooks) this.checkOverlap(hook);
		this.hooks.add(hook);
		return hook;
	}

	/** Two test cases that answer every message of one type can never run in parallel */
	private checkOverlap(hook: Hook): void {
		const key = answerKey(hook.step);
		if (key === undefined || hook.testCaseId === undefined) return;
		for (const other of this.hooks) {
			if (other.persistent || other.testCaseId === hook.testCaseId || answerKey(other.step) !== key) continue;
			const error = this.overlapError(other, hook, stepOperation(hook.step));
			this.trackUnhandledError(error, other.testCaseId);
			throw error;
		}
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
		if (testCaseId) {
			this.hooks.removeTestCase(testCaseId);
			this.arrived.delete(testCaseId);
		} else {
			this.hooks.clear();
			this.arrived.clear();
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
	 */
	protected async executeHandlers<TMessage, TContext = unknown>(
		step: Step,
		message: TMessage,
		context?: TContext,
		options: { observe?: boolean } = {}
	): Promise<HookDecision<TMessage>> {
		let current: unknown = message;
		let changed = false;

		for (const handler of step.handlers) {
			const answers = ANSWERS.has(handler.type);
			if (options.observe && (answers || handler.type === "drop")) break;
			if (handler.type === "drop") return { decision: "drop" };

			const result = await this.executeHandler(handler, step, current, context);
			if (answers) return { decision: "answer", answer: result };
			if (result !== undefined || handler.type === "transform") {
				changed = true;
				current = result;
			}
		}

		return changed ? { decision: "forward", message: current as TMessage } : { decision: "none", message };
	}

	/**
	 * Run the chains of all hooks of a dispatched message, in their order and each from the original message.
	 *
	 * An error of an observer belongs to its test case and does not stop the others; an error of the
	 * deciding hook is thrown when all have run. A wait gets the message, and its step runs the handlers,
	 * unless the wait decides or `runWait` is set.
	 */
	protected async runHooks<TMessage, TContext = unknown>(
		{ hooks, deciding, wait }: Dispatch,
		message: TMessage,
		options: { context?: TContext; runWait?: boolean } = {}
	): Promise<HookDecision<TMessage>> {
		let result: HookDecision<TMessage> = { decision: "none", message };
		let failure: { error: unknown } | undefined;

		for (const hook of hooks) {
			const decides = hook === deciding;
			try {
				if (hook !== wait || decides || options.runWait) {
					const decision = await this.executeHandlers(hook.step, message, options.context, { observe: !decides });
					if (decides) result = decision;
				}
				this.resolveHook(hook, message);
			} catch (reason) {
				const error = reason instanceof Error ? reason : this.thrownValue(hook, reason);
				if (hook === wait) this.rejectHook(hook, error);
				else if (!decides) this.trackUnhandledError(error, hook.testCaseId);
				if (decides) failure = { error };
			}
		}

		if (failure) throw failure.error;
		return result;
	}

	/** Something that is no Error was thrown */
	private thrownValue(hook: Hook, value: unknown): Error {
		const reason = typeof value === "string" ? value : describeValue(value);
		const details = { ...this.place(), reason, function: stepLabel(hook.step), errorName: typeof value };
		return createError("ERR_HANDLER_THREW", details, { cause: value });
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
		const { testCaseId, exclusive = this.exclusiveHooks, proxy = false, accepts } = options;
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
		const wait = matching.find((hook) => hook.pending);
		const hooks = matching.filter((hook) => !hook.pending || hook === wait);
		for (const hook of hooks) hook.callCount = (hook.callCount ?? 0) + 1;
		if (type !== undefined) this.noteArrival(type, testCaseId ?? own[0]?.testCaseId, payloadOf(message));
		if (wait) this.noteTaken(wait);

		const deciding = hooks.find((hook) => canDecide(hook, proxy));
		const observers = hooks.filter((hook) => hook !== deciding && hook !== wait);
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

	/** Ask the matcher of a hook. An error in it means no match, and is kept for the message of a timeout. */
	protected matches(hook: Hook, message: unknown): boolean {
		try {
			return hook.isMatch(message);
		} catch (error) {
			hook.matcherError ??= { error, reason: String(error), message };
			return false;
		}
	}

	/**
	 * Find the first unresolved hook matching `message`.
	 *
	 * @param testCaseId - When provided, only hooks owned by this test case
	 *   (or persistent scenario-level hooks) are considered. Omit for
	 *   inbound-driven dispatch where the originating test case is unknown.
	 * @deprecated `dispatch()` gives all hooks of a message
	 */
	protected findMatchingHook(message: unknown, testCaseId?: string): Hook | null {
		for (const hook of this.hooks.candidates(messageTypeOf(message), testCaseId)) {
			if (hook.resolved || hook.taken || !this.matches(hook, message)) continue;
			hook.callCount = (hook.callCount ?? 0) + 1;
			return hook;
		}
		return null;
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
	 */
	protected resolveHook(hook: Hook, value: unknown): void {
		if (hook.pending) {
			hook.pending.resolve(value);
			hook.resolved = true;
			this.noteTaken(hook);
		}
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
	 * Await a hook's pending with timeout.
	 * Returns the resolved value or throws on timeout, and at once when the test case ends.
	 */
	protected async awaitHook(hook: Hook, timeout: number, { signal, steps }: StepContext = {}): Promise<unknown> {
		const { pending } = hook;
		if (!pending) {
			throw createError("ERR_INTERNAL", { owner: this.name, reason: `${stepLabel(hook.step)} cannot wait` });
		}
		signal?.throwIfAborted();

		let timer: ReturnType<typeof setTimeout> | undefined;
		let onAbort: (() => void) | undefined;
		const ended = new Promise<never>((_, reject) => {
			timer = setTimeout(() => reject(this.waitTimeout(hook, timeout, steps)), timeout);
			onAbort = () => reject(signal?.reason);
			signal?.addEventListener("abort", onAbort, { once: true });
		});

		try {
			return await Promise.race([pending.promise, ended]);
		} finally {
			clearTimeout(timer);
			if (onAbort) signal?.removeEventListener("abort", onAbort);
		}
	}

	private waitTimeout(hook: Hook, timeout: number, steps?: readonly Step[]): Error {
		const details = { ...this.place(), timeout, ...describeWait(hook, this.arrived.get(hook.testCaseId), steps) };
		return createError("ERR_WAIT_TIMEOUT", details, { cause: this.matcherError(hook) });
	}

	private matcherError({ step, matcherError }: Hook): Error | undefined {
		if (!matcherError) return undefined;
		const { error, message } = matcherError;
		const details = {
			...this.place(),
			hook: step.type,
			operation: stepOperation(step),
			errorName: error instanceof Error ? error.name : typeof error,
			reason: error instanceof Error ? error.message : String(error),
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

	private noteArrival(type: string, testCaseId: string | undefined, payload: unknown): void {
		for (const id of testCaseId === undefined ? this.hooks.testCaseIds() : [testCaseId]) {
			let log = this.arrived.get(id);
			if (!log) {
				log = new ArrivalLog();
				this.arrived.set(id, log);
			}
			log.note(type, payload);
		}
	}

	/** @internal */
	describeWait(step: Step, steps: readonly Step[]): ErrorDetails | undefined {
		const hook = this.findHookByStepId(step.id);
		return hook && describeWait(hook, this.arrived.get(hook.testCaseId), steps);
	}

	/** A wait step has got its message, no other one will reach it */
	private noteTaken(hook: Hook): void {
		hook.taken = true;
		const type = stepOperation(hook.step);
		if (type !== undefined) this.arrived.get(hook.testCaseId)?.noteTaken(type, hook.step);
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
	return step.handlers.some(({ type }) => type === "drop" || ANSWERS.has(type) || (proxy && CHANGES.has(type)));
}

/** The messages that a mock without a matcher answers; undefined for every other step */
function answerKey(step: Step): string | undefined {
	if (!step.handlers.some(({ type }) => ANSWERS.has(type))) return undefined;
	const operation = stepOperation(step);
	const { matcher, traceId, linkId, options } = step.params as Record<string, unknown>;
	if (operation === undefined || matcher || traceId || linkId) return undefined;
	const { method, path } = Object(options);
	return JSON.stringify([operation, method, path]);
}
