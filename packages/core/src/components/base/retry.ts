/**
 * Retry / Polling Runner
 *
 * Generic step-level retry primitive used by SyncClient.request and
 * DataSource.exec. Pure logic — no component, protocol, or adapter dependencies.
 *
 * Retry-while semantics: predicate returns true to keep retrying, false to stop.
 */

import { setTimeout as sleep, setImmediate as yieldToLoop } from "node:timers/promises";
import { RetryTimeoutError } from "../../errors/testurio-error";
import { patience } from "../../execution/time-limit";
import { toError } from "../../utils";
import type { RetryOptions, RetryPolicy, RetryPredicate } from "./retry.types";

const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_INTERVAL_MS = 1000;
const DEFAULT_RETRY_ON_ERROR = true;

export { RetryTimeoutError };

/**
 * Normalize a `.retry(...)` call into a `RetryPolicy`.
 *
 * Handles three call shapes:
 * - `normalizeRetryPolicy(pred)` — all defaults.
 * - `normalizeRetryPolicy(pred, timeoutMs)` — numeric timeout, default interval/retryOnError.
 * - `normalizeRetryPolicy(pred, options)` — partial options merged with defaults.
 */
export function normalizeRetryPolicy<T>(
	predicate: RetryPredicate<T>,
	timeoutOrOptions?: number | RetryOptions
): RetryPolicy<T> {
	if (timeoutOrOptions === undefined) {
		return {
			predicate,
			timeout: DEFAULT_TIMEOUT_MS,
			interval: DEFAULT_INTERVAL_MS,
			retryOnError: DEFAULT_RETRY_ON_ERROR,
		};
	}
	if (typeof timeoutOrOptions === "number") {
		return {
			predicate,
			timeout: timeoutOrOptions,
			interval: DEFAULT_INTERVAL_MS,
			retryOnError: DEFAULT_RETRY_ON_ERROR,
		};
	}
	return {
		predicate,
		timeout: timeoutOrOptions.timeout ?? DEFAULT_TIMEOUT_MS,
		interval: timeoutOrOptions.interval ?? DEFAULT_INTERVAL_MS,
		retryOnError: timeoutOrOptions.retryOnError ?? DEFAULT_RETRY_ON_ERROR,
	};
}

/**
 * Run `attempt` repeatedly until `policy.predicate` returns false on its
 * result, or `policy.timeout` elapses.
 *
 * The limit also ends an attempt, a predicate or a pause that is still running. The attempt gets a
 * signal that is aborted then, and when `options.signal` is; that one ends the loop with its reason.
 *
 * Error handling:
 * - If an attempt throws and `policy.retryOnError` is true, the error is
 *   swallowed (recorded as `lastError`) and the loop continues.
 * - If `policy.retryOnError` is false, the attempt error is rethrown
 *   immediately (no `RetryTimeoutError` wrapping).
 * - If the predicate itself throws, the error aborts the loop and is
 *   rethrown — a buggy predicate is a test-author error, not a "not ready" signal.
 */
export async function runWithRetry<T>(
	policy: RetryPolicy<T>,
	attempt: (signal: AbortSignal) => Promise<T>,
	description: string,
	options: { signal?: AbortSignal } = {}
): Promise<T> {
	const outer = options.signal;
	outer?.throwIfAborted();

	const start = performance.now();
	const controller = new AbortController();
	const { signal } = controller;
	let attempts = 0;
	let lastResult: T | undefined;
	let lastError: Error | undefined;

	const poll = async (): Promise<T> => {
		for (;;) {
			attempts += 1;
			try {
				lastResult = await attempt(signal);
				lastError = undefined;
			} catch (error) {
				if (!policy.retryOnError) throw error;
				lastError = toError(error);
			}
			signal.throwIfAborted();
			// Predicate exceptions propagate — buggy predicate is a test-author error.
			if (!lastError && !(await policy.predicate(lastResult as T))) return lastResult as T;
			// Without a pause of its own the loop would let no timer run, not even the one of its limit
			await (policy.interval > 0 ? sleep(policy.interval, undefined, { signal }) : yieldToLoop(undefined, { signal }));
		}
	};

	const ended = new Promise<never>((_, reject) => {
		signal.addEventListener("abort", () => reject(signal.reason), { once: true });
	});
	const onOuterAbort = () => controller.abort(outer?.reason);
	outer?.addEventListener("abort", onOuterAbort, { once: true });
	const onLimit = () => {
		// A timer may fire a little early
		const elapsed = Math.max(Math.round(performance.now() - start), policy.timeout);
		controller.abort(new RetryTimeoutError(attempts, elapsed, lastResult, lastError, description));
	};
	const limit = patience(policy.timeout);
	const timer = limit === undefined ? undefined : setTimeout(onLimit, limit);

	try {
		return await Promise.race([poll(), ended]);
	} finally {
		clearTimeout(timer);
		outer?.removeEventListener("abort", onOuterAbort);
	}
}
