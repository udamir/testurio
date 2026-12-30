/**
 * How messages and reports name a step.
 */

import type { Step } from "../components/base/step.types";
import { shownOperation, stepLabel } from "../components/base/wait-message";

/** waitEvent("pong"), or exec "seed" for a step without an operation */
export function stepName(step: Step): string {
	const { type, description } = step;
	if (shownOperation(step) !== undefined || !description || description === type || description.startsWith(`${type} `))
		return stepLabel(step);
	return `${type} "${description}"`;
}
