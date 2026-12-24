/**
 * Base Component - Abstract base class for all test components.
 *
 * Three-phase execution model:
 * 1. registerHook(step) - Register hooks before execution
 * 2. executeStep(step) - Execute each step
 * 3. clearHooks() - Cleanup after execution
 */

import { createDeferred, generateId } from "../../utils";
import type { Component, ComponentState, ITestCaseContext } from "./base.types";
import type { Hook } from "./hook.types";
import type { Handler, Step } from "./step.types";

export abstract class BaseComponent<TStepBuilder = unknown> implements Component<TStepBuilder> {
	readonly name: string;
	protected state: ComponentState = "created";
	protected hooks: Hook[] = [];
	/**
	 * v5.5 — entries carry an optional `testCaseId` so per-TC components can
	 * attribute errors to the originating TC. Single-arg `trackUnhandledError`
	 * calls store `testCaseId: undefined` (scenario-level error).
	 */
	protected unhandledErrors: { error: Error; testCaseId?: string }[] = [];
	/** Messages without a matching hook for each test case: type -> number, for the text of a timeout */
	private readonly unmatched = new Map<string | undefined, Map<string, number>>();

	constructor(name: string) {
		this.name = name;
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
	abstract executeStep(step: Step): Promise<void>;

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
	 * @returns New value to chain, null to terminate, undefined to keep current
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
	getUnhandledErrorEntries(): ReadonlyArray<{ error: Error; testCaseId?: string }> {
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
		const hook: Hook = {
			id: generateId("hook_"),
			stepId: step.id,
			testCaseId: step.testCaseId,
			isMatch: this.createHookMatcher(step),
			step: step,
			persistent: step.testCaseId === undefined,
			pending: withPending ? createDeferred() : undefined,
		};
		this.hooks.push(hook);
		return hook;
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
			this.hooks = this.hooks.filter((hook) => hook.persistent || hook.testCaseId !== testCaseId);
			this.unmatched.delete(testCaseId);
		} else {
			this.hooks = [];
			this.unmatched.clear();
		}
	}

	getAllHooks(): Hook[] {
		return [...this.hooks];
	}

	getHookById(id: string): Hook | undefined {
		return this.hooks.find((hook) => hook.id === id);
	}

	// =========================================================================
	// Handler Execution
	// =========================================================================

	/**
	 * Execute handlers for a step with result chaining.
	 *
	 * Return value semantics:
	 * - null = terminate chain (message dropped)
	 * - undefined = keep current value, continue
	 * - other = use as new value, continue
	 */
	protected async executeHandlers<TMessage, TContext = unknown>(
		step: Step,
		message: TMessage,
		context?: TContext
	): Promise<TMessage | null> {
		let current = message;

		for (const handler of step.handlers) {
			const result = await this.executeHandler(handler, step, current, context);

			if (result === null) {
				return null;
			}

			if (result !== undefined) {
				current = result as TMessage;
			}
		}

		return current;
	}

	// =========================================================================
	// Hook Utilities
	// =========================================================================

	/**
	 * Find the first unresolved hook matching `message`.
	 *
	 * @param testCaseId - When provided, only hooks owned by this test case
	 *   (or persistent scenario-level hooks) are considered. Omit for
	 *   inbound-driven dispatch where the originating test case is unknown.
	 */
	protected findMatchingHook(message: unknown, testCaseId?: string): Hook | null {
		for (const hook of this.hooks) {
			if (hook.resolved) continue;
			if (testCaseId !== undefined && !hook.persistent && hook.testCaseId !== testCaseId) {
				continue;
			}
			try {
				if (hook.isMatch(message)) {
					return hook;
				}
			} catch {
				// Matcher error = no match
			}
		}
		return null;
	}

	protected removeHook(hookId: string): void {
		this.hooks = this.hooks.filter((h) => h.id !== hookId);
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
		}
	}

	/**
	 * Reject a hook's pending with an error.
	 * Removes non-persistent hooks automatically.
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
			this.removeHook(hook.id);
		}
	}

	/**
	 * Await a hook's pending with timeout.
	 * Returns the resolved value or throws on timeout.
	 */
	protected async awaitHook(hook: Hook, timeout: number): Promise<unknown> {
		if (!hook.pending) {
			throw new Error(`Hook ${hook.id} has no pending`);
		}

		let timer: ReturnType<typeof setTimeout> | undefined;
		const expired = new Promise<never>((_, reject) => {
			timer = setTimeout(() => reject(new Error(this.describeTimeout(hook, timeout))), timeout);
		});

		try {
			return await Promise.race([hook.pending.promise, expired]);
		} finally {
			clearTimeout(timer);
		}
	}

	private describeTimeout(hook: Hook, timeout: number): string {
		const waitedFor = `${this.name}: ${hook.step.description ?? hook.step.type}`;
		const others = [...(this.unmatched.get(hook.testCaseId) ?? [])]
			.map(([type, count]) => `${type} (${count})`)
			.join(", ");
		return `Timeout after ${timeout}ms: ${waitedFor}${others && `. Arrived without a matching hook: ${others}`}`;
	}

	/**
	 * Remember a message that no hook took, to name it when a wait step runs out of time.
	 * Without a known test case it is noted for every one that waits for something.
	 */
	protected noteUnmatched(messageType: string, testCaseId?: string): void {
		const testCaseIds = testCaseId === undefined ? this.hooks.map((hook) => hook.testCaseId) : [testCaseId];
		for (const id of new Set(testCaseIds)) {
			const counts = this.unmatched.get(id) ?? new Map<string, number>();
			this.unmatched.set(id, counts.set(messageType, (counts.get(messageType) ?? 0) + 1));
		}
	}

	/**
	 * Find hook by step ID.
	 */
	protected findHookByStepId(stepId: string): Hook | undefined {
		return this.hooks.find((h) => h.step?.id === stepId);
	}

	// =========================================================================
	// Lifecycle
	// =========================================================================

	async start(): Promise<void> {
		if (this.state !== "created" && this.state !== "stopped") {
			throw new Error(`Cannot start component ${this.name} in state ${this.state}`);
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
			throw new Error(`Cannot stop component ${this.name} in state ${this.state}`);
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
}
