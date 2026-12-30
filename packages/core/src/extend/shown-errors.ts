/** Which object a test case gets for an error of a module */

import type { Step } from "../components/base/step.types";
import { copyOfError } from "./hide";
import { shownError } from "./secret";

/** By the error: its text, and what each test case, or scenario, has got of it. For all components, because a module may share a constant */
const FAILURES = new WeakMap<Error, { message: string; given: WeakMap<object, Error>; isGiven: boolean }>();

export class ShownErrors {
	/** By what the module has thrown */
	private readonly copies = new WeakMap<object, unknown>();
	/** The same for steps with a secret value */
	private readonly bare = new WeakMap<object, unknown>();

	/** Always the same copy, so that an error is told once. A step with a secret value has its own one */
	of(error: unknown, secretStep?: Step): unknown {
		if (typeof error !== "object" || error === null) return shownError(error, secretStep);
		const copies = secretStep ? this.bare : this.copies;
		const known = copies.get(error);
		if (known !== undefined) return known;
		const copy = shownError(error, secretStep, error instanceof Error ? FAILURES.get(error)?.message : undefined);
		copies.set(error, copy);
		if (typeof copy === "object" && copy !== null) copies.set(copy, copy);
		return copy;
	}

	/**
	 * A module may give one object to several test cases, for example a constant. Each has to fail, and once.
	 *
	 * @param user - The test case, or the scenario when it belongs to none
	 */
	once(user: object, error: Error): Error {
		const known = FAILURES.get(error) ?? {
			message: error.message,
			given: new WeakMap<object, Error>(),
			isGiven: false,
		};
		FAILURES.set(error, known);
		const own = known.given.get(user) ?? (known.isGiven ? copyOfError(error, known.message) : error);
		known.isGiven = true;
		known.given.set(user, own);
		return own;
	}
}
