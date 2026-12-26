/**
 * Options of every wait step.
 */

import type { Step } from "./step.types";

export interface WaitOptions {
	/**
	 * Fail when the message arrived before the step began. Default false: the step accepts what has arrived
	 * since the test case started.
	 */
	strictOrder?: boolean;
}

/** Whether an arrival before the step began is an error */
export function isStrict({ params }: Step): boolean {
	return typeof params === "object" && params !== null && "strictOrder" in params && params.strictOrder === true;
}
