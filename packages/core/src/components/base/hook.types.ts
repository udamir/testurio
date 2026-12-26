/**
 * Hook Types
 *
 * Runtime hook types - created from Steps during Phase 1.
 * Hooks are pure data - component manages all execution state.
 */

import type { Deferred } from "../../utils";
import type { Step } from "./step.types";

// =============================================================================
// Runtime Hook
// =============================================================================

/**
 * Hook - runtime representation created from Step
 *
 * Created by component from Step during Phase 1 (Hook Registration).
 * Hook is pure data - component manages all execution state.
 *
 * Note: Hook is intentionally non-generic to avoid contravariance issues.
 * All message/payload types are `unknown` at the hook level.
 * Type safety is enforced at the component API level (step builders, handlers).
 */
export interface Hook {
	/** Unique identifier for cleanup/lookup */
	id: string;

	/** Step ID that created this hook */
	stepId: string;

	/**
	 * Test case ID that owns this hook.
	 * Used for hook isolation - only clear hooks for this test case.
	 * Hooks without testCaseId (init phase) are preserved across all test cases.
	 */
	testCaseId?: string;

	/**
	 * Predicate to match incoming messages.
	 * Created by component from Step params.
	 * Accepts `unknown` - the matcher implementation handles type narrowing.
	 */
	isMatch: (message: unknown) => boolean;

	/**
	 * Reference to Step (contains handlers, params, mode).
	 * Component executes handlers by switching on handler.type.
	 */
	step: Step;

	/**
	 * Survive test case cleanup.
	 * True for init hooks (testCaseId === undefined).
	 */
	persistent: boolean;

	/**
	 * Pending deferred for wait steps.
	 * Created during registerHook for steps that need to wait for a value.
	 * Resolved when matching message/response arrives.
	 * Uses `unknown` to avoid contravariance issues - callers cast as needed.
	 */
	pending?: Deferred<unknown>;

	/**
	 * Whether the hook's pending has been resolved.
	 * Used to skip already-resolved hooks in message matching.
	 */
	resolved?: boolean;

	/** Message types that the hook can match; undefined = every message has to be tried */
	messageTypes?: readonly string[];

	/** How all types begin that the hook can match, when `messageTypes` is not known */
	typePrefix?: string;

	/** Set for a mock that answers every message of a kind, see `answerKey()` */
	answerKey?: string;

	/** Position in the order of declaration, set by the index */
	order?: number;

	/** Aborted when its test case ends, or its scenario for a hook of init() */
	end?: AbortSignal;

	/** Messages that the hook got */
	callCount?: number;

	/** A wait step whose message has arrived, while its handlers may still run */
	taken?: boolean;

	/** When it arrived, on the clock of performance.now() */
	takenAt?: number;

	/** First error that the matcher threw. The hook counts as not matching then. */
	matcherError?: { error: unknown; reason: string; message: unknown };
}
