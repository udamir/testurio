/**
 * Finds mocks and `on...` hooks that no message reached.
 */

import { shownOperation } from "../components/base/wait-message";
import { createWarning, type TestWarning } from "../errors/create-error";
import type { StepRun } from "./step-executor";

/** @param end - Index of the first step that does not count, because the test case failed there */
export function unusedHooks(run: StepRun, end = run.steps.length): TestWarning[] {
	return run.steps.slice(0, end).flatMap((step, index) => {
		const hook = run.hooks.get(step);
		if (step.mode !== "hook" || !hook || hook.pending || !isUnused(hook.callCount, run.watch.wasCalled(step))) {
			return [];
		}
		const { component } = step;
		return createWarning("WARN_UNUSED_HOOK", {
			component: component.name,
			componentType: component.kind,
			hook: step.type,
			operation: shownOperation(step),
			arrived: component.describeWait?.(step, run.steps)?.arrived,
			step: index + 1,
		});
	});
}

/** A component that counts no calls says nothing about a hook without functions of the user */
function isUnused(callCount: number | undefined, wasCalled: boolean | undefined): boolean {
	if (callCount || wasCalled) return false;
	return callCount === 0 || wasCalled === false;
}
