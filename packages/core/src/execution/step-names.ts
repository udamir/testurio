/**
 * How messages and reports name a step.
 */

import type { Step } from "../components/base/step.types";
import { stepLabel, stepOperation } from "../components/base/wait-message";

/** waitEvent("pong"), or exec "seed" for a step without an operation */
export function stepName(step: Step): string {
	const { type, description } = step;
	if (stepOperation(step) !== undefined || !description || description === type) return stepLabel(step);
	return `${type} "${description}"`;
}
