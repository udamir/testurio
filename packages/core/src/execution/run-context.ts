/**
 * Which scenario and which part of it called a function of the user.
 */

import { AsyncLocalStorage } from "node:async_hooks";

interface RunContext {
	/** The TestScenario object */
	scenario: object;
	/** For example `step 2 exec "seed"` */
	place: string;
}

const storage = new AsyncLocalStorage<RunContext>();

export function runInContext<T>(context: RunContext, run: () => T): T {
	return storage.run(context, run);
}

/** The part of `scenario` that this code was called from; undefined when it was not called by it */
export function currentPlace(scenario: object): string | undefined {
	const context = storage.getStore();
	return context?.scenario === scenario ? context.place : undefined;
}
