/**
 * Base Component Types
 *
 * Common types for all components - interfaces that allow
 * TestScenario and TestCaseBuilder to work with any component type.
 */

import type { TestWarning } from "../../errors/create-error";
import type { ErrorDetails } from "../../errors/render";
import type { ResultAttachment } from "../../execution/execution.types";
import type { Address } from "../../protocols/base/base.types";
import type { StepContext } from "./dispatch.types";
import type { Hook } from "./hook.types";
import type { Step } from "./step.types";

/**
 * An error outside of the steps, as the components track it
 * @internal
 */
export interface UnhandledError {
	error: Error;
	/** Test case that it belongs to; undefined = every one */
	testCaseId?: string;
	/** Set by a proxy that passed a failed ending on to its client: `endingKey()` */
	ending?: string;
	/** The hook of the test that has found it, for the place in the message */
	step?: Step;
}

/**
 * How long a component runs. `"scenario"`: it starts and stops with each scenario. `"file"`: it runs on for all
 * scenarios of a test file. `"run"`: it runs on for all scenarios and files of the process.
 */
export type Lifetime = "scenario" | "file" | "run";

/** Part of a component in the test, for the order in which components start and stop */
export type ComponentRole = "resource" | "server" | "proxy" | "client";

/** What a component has found in init() or stop(). The warnings are those of the run. */
export interface PhaseReport {
	warnings?: readonly TestWarning[];
}

/** What a component gives at the end of init() */
export interface InitReport extends PhaseReport {
	/** For the results of the test cases that a failed init() breaks */
	attachments: readonly ResultAttachment[];
}

/** Addresses of a component. Those with a port of 0 or a function are known after its start. */
export interface ComponentAddresses {
	listen?: Address;
	target?: Address;
}

// =============================================================================
// Component Interface
// =============================================================================

/**
 * Common component interface shared by all components.
 *
 * This interface allows TestScenario and TestCaseBuilder to work with
 * any component type uniformly.
 *
 * Implements three-phase execution model:
 * - Phase 1: registerHook(step) - Register hooks before execution
 * - Phase 2: executeStep(step) - Execute each step
 * - Phase 3: clearHooks() - Cleanup after execution
 */
export interface Component<TStepBuilder = unknown> {
	/** Component name (must be unique within scenario) */
	readonly name: string;

	/** Name of its class, for messages */
	readonly kind?: string;

	readonly role?: ComponentRole;

	/** When the component stops. Default `"scenario"` */
	readonly lifetime?: Lifetime;

	/** Get current component state */
	getState(): string;

	/** Check if component is started */
	isStarted(): boolean;

	/** Check if component is stopped */
	isStopped(): boolean;

	/** Start the component */
	start(): Promise<void>;

	/** Stop the component */
	stop(): Promise<void>;

	/**
	 * Called instead of start() when a kept component runs already and another scenario begins to use it.
	 * Opens again what has ended and asks again for addresses that a function returns.
	 * @internal
	 */
	resume?(): Promise<void>;

	/**
	 * Create a step builder for use in testCase.
	 * @param context - Test case builder context
	 */
	createStepBuilder(context: ITestCaseContext): TStepBuilder;

	// =========================================================================
	// Three-Phase Execution
	// =========================================================================

	/**
	 * Phase 1: Register a hook for a step.
	 * Called by executor for steps with mode="hook" or mode="wait".
	 * Creates Hook from Step and stores it for message matching.
	 * May perform async setup (e.g., subscriptions) before returning.
	 * @param step - The step to create a hook for
	 * @param withPending - If true, creates a pending Deferred for wait steps
	 * @returns The created Hook
	 */
	registerHook(step: Step, withPending?: boolean): Promise<Hook>;

	/**
	 * Phase 1.5: Optional readiness hook.
	 *
	 * If implemented, the executor invokes this method on each component after
	 * `Promise.all(registerHook(...))` resolves (Phase 1) and before the Phase 2
	 * `executeStep` loop begins. Use this when a component needs to perform setup
	 * that depends on the **full** set of hooks registered for the test case.
	 *
	 * Failures bubble up identically to Phase 1 failures: any rejected
	 * `afterHooksRegistered` aborts the test case before any action runs.
	 *
	 * **v5.6 widening (task 037)**: receives `testCaseId` so per-TC components
	 * (e.g. `Subscriber` under per-test-case isolation) can branch on the
	 * originating TC. Existing components that ignore the argument remain
	 * source-compatible.
	 *
	 * @param testCaseId - Originating test case id
	 */
	afterHooksRegistered?(testCaseId: string): Promise<void>;

	/**
	 * Phase 2: Execute a step.
	 * Called by executor for ALL steps.
	 * Behavior depends on step.mode:
	 *   - "action": Execute the action (send message, make request, etc.)
	 *   - "hook": No-op (hook already registered in Phase 1)
	 *   - "wait": Wait for hook to be triggered
	 */
	executeStep(step: Step, context?: StepContext): Promise<void>;

	/**
	 * Phase 3: Clear hooks.
	 * Called by executor after step execution (success or error).
	 *
	 * **v5.2 widening (task 037)**: return type widened to `void | Promise<void>`
	 * so per-TC components (e.g. `Subscriber`) can await per-TC adapter
	 * teardown. Callers MUST `await` the result.
	 *
	 * @param testCaseId - If provided, removes non-persistent hooks with matching testCaseId.
	 *                     If empty/undefined, clears all hooks.
	 */
	clearHooks(testCaseId?: string): void | Promise<void>;

	// =========================================================================
	// Error Tracking
	// =========================================================================

	/** Get unhandled errors */
	getUnhandledErrors(): Error[];

	/**
	 * Get unhandled errors with their originating test case id (if any).
	 * Used by `TestScenario` to attribute per-test-case errors under parallel
	 * execution.
	 */
	getUnhandledErrorEntries(): ReadonlyArray<UnhandledError>;

	/**
	 * Failed endings of connections that a disconnect hook expected, each as `endingKey()`
	 * @internal
	 */
	getExpectedEndings?(): ReadonlyArray<string>;

	/**
	 * Endings for which a proxy has no failure: it made them itself, or onBackendDisconnect() expected them.
	 * Each as `endingKey()`
	 * @internal
	 */
	getSettledEndings?(): ReadonlyArray<string>;

	/**
	 * Clear unhandled errors. When `testCaseId` is provided, only that test
	 * case's errors (and scenario-level errors) are cleared; other test cases'
	 * errors are retained. Omit to clear all.
	 */
	clearUnhandledErrors(testCaseId?: string): void;

	// =========================================================================
	// Information for the scenario
	// =========================================================================

	/** Objects that two running scenarios may not share, for example an adapter */
	getResources?(): readonly object[];

	getAddresses?(): ComponentAddresses;

	/** Handlers of a test case, or of init() and stop() without an id, that have not ended yet */
	runningHandlers?(testCaseId?: string): ReadonlyArray<Promise<unknown>>;

	/**
	 * What a hook or wait step is waiting for and what arrived instead: `awaited`, `arrived`, `nearest`
	 * @internal
	 */
	describeWait?(step: Step, steps: readonly Step[]): ErrorDetails | undefined;

	/**
	 * Requests that are still in work, for the message of a timeout: `3 requests in work`
	 * @internal
	 */
	describeLoad?(): string | undefined;

	/** Findings about a test case that do not fail it */
	getWarnings?(testCaseId: string): readonly TestWarning[];

	/** The result of a test case is known. What the component tells about it later belongs to the run */
	endTestCase?(testCaseId: string): void;

	/** These errors are in a result */
	noteTold?(errors: readonly Error[]): void;

	/** What no result has told, asked for once at the end of a scenario */
	takeUntold?(): readonly TestWarning[];

	// =========================================================================
	// What has ended. Asked is only a component that has started, and nobody after a cancel
	// =========================================================================

	/**
	 * The steps of init() have ended, also when one has failed, and no test case has started. An error breaks the test
	 * cases. All components are asked at the same time, with one `stopTimeout`.
	 */
	initEnded?(end: { failed: boolean }): Promise<InitReport>;

	/**
	 * Close what only init() needed. Comes after `initEnded()` of all components, and the first test case waits for it.
	 * An error breaks the test cases.
	 *
	 * @param signal - Aborted after `stopTimeout`. Nobody hears of a later error
	 */
	closeInit?(signal: AbortSignal): Promise<void> | Promise<PhaseReport>;

	/**
	 * The steps of stop() have ended, and the component still runs. An error is a warning. All components are asked at
	 * the same time, with one `stopTimeout`.
	 */
	stopEnded?(): Promise<PhaseReport>;

	/**
	 * A test case has failed. Called once: before its after() steps, or later when the failure is found later, but not
	 * for an error of `clearHooks()`. An error is a warning. Shares half of `stopTimeout` with `stepsEnded()`.
	 *
	 * @returns Files for the result
	 */
	testCaseFailed?(testCaseId: string, testCaseName: string): Promise<readonly ResultAttachment[]>;

	/**
	 * All steps of a test case have ended, also those of after(). Its hooks are still there. An error is a warning.
	 *
	 * @returns Files for the result
	 */
	stepsEnded?(testCaseId: string, failed: boolean, testCaseName: string): Promise<readonly ResultAttachment[]>;
}

// =============================================================================
// Test Case Builder Interface
// =============================================================================

/**
 * Test case builder context for step registration.
 *
 * Passed to StepBuilder constructor - allows builders to register steps.
 * This is a minimal interface that works with any TestCaseBuilder implementation.
 */
export interface ITestCaseContext {
	/** Current test phase (accepts any string for compatibility) */
	phase: string;

	/** Test case ID for hook isolation (optional) */
	testCaseId?: string;

	/** Test case name for messages (optional) */
	testCaseName?: string;

	/**
	 * Register a step in the test case.
	 * Accepts Step object (pure data, no action function).
	 */
	registerStep(step: Step): void;
}

// =============================================================================
// Component State
// =============================================================================

/**
 * Component lifecycle state
 */
export type ComponentState = "created" | "starting" | "started" | "stopping" | "stopped" | "error";

// =============================================================================
// Component Options
// =============================================================================

/**
 * Options for dynamic component creation
 */
export interface CreateComponentOptions {
	scope?: "scenario" | "testCase";
}

// =============================================================================
// Payload Matchers
// =============================================================================

/**
 * Match by trace ID (for correlating request/response)
 */
export interface TraceIdMatcher {
	type: "traceId";
	value: string;
}

/**
 * Match by custom function
 */
export interface FunctionMatcher<T = unknown> {
	type: "function";
	fn: (payload: T) => boolean;
}

/**
 * Payload matcher - matches by traceId or custom function
 */
export type PayloadMatcher<T = unknown> = TraceIdMatcher | FunctionMatcher<T>;

// Re-export Hook type for convenience
export type { Hook };
