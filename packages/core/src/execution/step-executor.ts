/**
 * Step Executor
 *
 * Implements three-phase execution model for test steps:
 * - Phase 1: Register hooks (for steps with mode="hook" or mode="wait")
 * - Phase 2: Execute steps (call component.executeStep for each step)
 * - Phase 3: Cleanup (call component.clearHooks for each component)
 */

import type { Component } from "../components/base/base.types";
import type { Step } from "../components/base/step.types";
import type { AssertionResult, StepExecutionResult, StepInfo, TestStepResult } from "./execution.types";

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
	/** Default timeout for steps (ms) */
	timeout?: number;
	/** Abort signal for cancellation */
	abortSignal?: AbortSignal;
	/** Callback after each step completes */
	onStepComplete?: (result: StepExecutionResult, index: number) => void;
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
 * @returns Array of step results
 */
export async function executeSteps(
	steps: Step[],
	testCaseId: string,
	options?: StepExecutionOptions
): Promise<StepExecutionResult[]> {
	const results: StepExecutionResult[] = [];
	const components = new Set<Component>(steps.map((s) => s.component));
	const failFast = options?.failFast !== false; // Default true
	const cleanupFrom = options?.cleanupFrom ?? steps.length;
	let failed = false;

	try {
		// =========================================================================
		// PHASE 1: Register all hooks BEFORE any step execution (parallel)
		// =========================================================================
		const hookRegistrations = steps
			.filter((step) => step.mode === "hook" || step.mode === "wait")
			.map((step) => step.component.registerHook(step));
		await Promise.all(hookRegistrations);

		// =========================================================================
		// PHASE 1.5: Component readiness (post-hook, pre-execute)
		// =========================================================================
		// Components that need to perform setup based on the full set of registered
		// hooks (e.g. Subscriber with autoSubscribe: true calling startConsuming
		// after every topic is known) implement Component.afterHooksRegistered.
		// Failures bubble up like Phase 1 failures and abort the test case.
		await Promise.all(Array.from(components).map((c) => c.afterHooksRegistered?.(testCaseId) ?? Promise.resolve()));

		// =========================================================================
		// PHASE 2: Execute steps in order
		// =========================================================================
		for (let i = 0; i < steps.length; i++) {
			if (failed && failFast && i < cleanupFrom) continue;

			const step = steps[i];
			const startTime = Date.now();

			// Check abort signal
			if (options?.abortSignal?.aborted) {
				results.push({
					step: toStepInfo(step),
					passed: false,
					duration: 0,
					startTime,
					endTime: Date.now(),
					error: new Error("Execution aborted"),
				});
				break;
			}

			try {
				await step.component.executeStep(step);

				const result: StepExecutionResult = {
					step: toStepInfo(step),
					passed: true,
					duration: Date.now() - startTime,
					startTime,
					endTime: Date.now(),
				};
				results.push(result);
				options?.onStepComplete?.(result, i);
			} catch (error) {
				const result: StepExecutionResult = {
					step: toStepInfo(step),
					passed: false,
					duration: Date.now() - startTime,
					startTime,
					endTime: Date.now(),
					error: error instanceof Error ? error : new Error(String(error)),
				};
				results.push(result);
				options?.onStepComplete?.(result, i);
				failed = true;
			}
		}
	} finally {
		// =========================================================================
		// PHASE 3: Cleanup hooks (always runs, even on error)
		// =========================================================================
		// v5.6 — `clearHooks` widened to `void | Promise<void>` so per-TC
		// components (Subscriber) can perform async per-TC teardown. Await each
		// cleanup individually so a slow teardown does not block the next.
		for (const component of components) {
			try {
				await component.clearHooks(testCaseId);
			} catch {
				// Ignore cleanup errors
			}
		}
	}

	return results;
}

/**
 * Extract step info for execution results.
 * Pure data - no action function.
 */
function toStepInfo(step: Step): StepInfo {
	const params = step.params as Record<string, unknown>;
	return {
		type: step.type,
		componentName: step.component.name,
		description: step.description,
		messageType: params?.messageType as string | undefined,
		metadata: step.metadata,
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
		type: result.step.type,
		description: result.step.description ?? result.step.type,
		componentName: result.step.componentName,
		messageType: result.step.messageType,
		passed: result.passed,
		duration: result.duration,
		startTime: result.startTime,
		endTime: result.endTime,
		error: result.error?.message,
		stackTrace: result.error?.stack,
		metadata,
		assertions,
	};
}

/**
 * Split a step's metadata bag into the typed `assertions[]` slot and the
 * remaining metadata. Returns `metadata: undefined` when the remaining bag
 * is empty so downstream code does not see empty objects.
 */
export function splitMetadataAssertions(source: Record<string, unknown> | undefined): {
	metadata: Record<string, unknown> | undefined;
	assertions: AssertionResult[] | undefined;
} {
	if (!source) {
		return { metadata: undefined, assertions: undefined };
	}
	const { assertions: rawAssertions, ...rest } = source;
	const assertions = Array.isArray(rawAssertions) ? (rawAssertions as AssertionResult[]) : undefined;
	const metadata = Object.keys(rest).length > 0 ? rest : undefined;
	return { metadata, assertions };
}

/**
 * Create step execution result summary
 */
export function summarizeStepResults(results: StepExecutionResult[]): {
	passed: number;
	failed: number;
	total: number;
	duration: number;
	allPassed: boolean;
} {
	const failed = results.filter((r) => !r.passed).length;
	return {
		passed: results.filter((r) => r.passed).length,
		failed,
		total: results.length,
		duration: results.reduce((sum, r) => sum + r.duration, 0),
		allPassed: failed === 0,
	};
}
