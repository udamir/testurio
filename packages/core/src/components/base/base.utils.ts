/**
 * Base Utilities
 *
 * Utility functions for components and builders.
 */

import { setTimeout } from "node:timers/promises";
import type { Message, MessageMatcher } from "../../protocols/base";
import { createDeferred } from "../../utils";
import type { PayloadMatcher } from "./base.types";
import type { Step } from "./step.types";

// =============================================================================
// Description Utility
// =============================================================================

/**
 * Extract optional description from overloaded function arguments.
 *
 * Many builder methods support both:
 * - `.assert(predicate)` - without description
 * - `.assert("description", predicate)` - with description
 *
 * This utility helps implement such overloads.
 *
 * @example
 * ```typescript
 * assert(...args: [string, PredicateFn] | [PredicateFn]): this {
 *   const [description, predicate] = withDesc(args);
 *   return this.addHandler({ type: "assert", description, params: { predicate } });
 * }
 * ```
 */
export function withDesc<T extends unknown[]>(args: [string, ...T] | [...T]): [string | undefined, ...T] {
	return (typeof args[0] === "string" ? [args[0], ...args.slice(1)] : [undefined, ...args]) as [
		string | undefined,
		...T,
	];
}

// =============================================================================
// Hook Matching Helpers
// =============================================================================

/**
 * Creates an `isMatch` function for protocol messages.
 *
 * This helper builds matching logic from messageType and optional payloadMatcher.
 *
 * @param messageType - Message type to match (string or function)
 * @param payloadMatcher - Optional payload-level matcher
 * @returns An `isMatch` function for use in Hook
 *
 * @example
 * ```typescript
 * const isMatch = createMessageMatcher("orderRequest", { type: "traceId", value: "123" });
 * ```
 */
export function createMessageMatcher<T = unknown>(
	messageType: string | MessageMatcher<T>,
	payloadMatcher?: PayloadMatcher<T>
): (message: Message<T>) => boolean {
	const isMatch = ({ type, payload, traceId }: Message<T>): boolean => {
		if (typeof messageType === "function" ? !messageType(type, payload) : messageType !== type) return false;
		if (!payloadMatcher) return true;
		return payloadMatcher.type === "traceId" ? traceId === payloadMatcher.value : payloadMatcher.fn(payload);
	};
	return typeof messageType === "function" ? isMatch : Object.assign(isMatch, { messageTypes: [messageType] });
}

// =============================================================================
// Errors
// =============================================================================

export { DropMessageError, TimeoutError } from "../../errors/testurio-error";

// =============================================================================
// Sleep Utility
// =============================================================================

/**
 * Sleep for specified milliseconds, or until the signal is aborted.
 */
export async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	await setTimeout(ms, undefined, { signal }).catch((error) => {
		if (!signal?.aborted) throw error;
	});
}

/** The value of `work`, or undefined when the signal comes first. `work` goes on then, but nobody hears of its end. */
export async function untilAborted<T>(
	work: Promise<T>,
	signal: AbortSignal | undefined
): Promise<{ value: T } | undefined> {
	const outcome = work.then((value) => ({ value }));
	if (!signal) return outcome;
	const aborted = createDeferred<undefined>();
	const abort = () => aborted.resolve(undefined);
	if (signal.aborted) abort();
	signal.addEventListener("abort", abort, { once: true });
	try {
		return await Promise.race([outcome, aborted.promise]);
	} finally {
		signal.removeEventListener("abort", abort);
	}
}

// =============================================================================
// Step Metadata Helper
// =============================================================================

/**
 * Merge a metadata patch onto a step in-place.
 *
 * The patch is shallow-merged over any existing `step.metadata`; later writes
 * win on key collision. Used by component `executeStep` (and hook handlers
 * like `handleIncomingRequest`) to record per-step payload data that reporters
 * surface via `step.metadata.{request|response|message|payload|data|body}`.
 *
 * @example
 * ```typescript
 * stampMetadata(step, { request: data });
 * // ... later, after response is received:
 * stampMetadata(step, { response });
 * // step.metadata === { request: data, response }
 * ```
 */
export function stampMetadata(step: Step, patch: Record<string, unknown>): void {
	step.metadata = { ...(step.metadata ?? {}), ...patch };
}
