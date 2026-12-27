/**
 * Watches the functions that the user gave to the handlers of steps: predicates, mocks, transforms.
 */

import type { Step } from "../components/base/step.types";
import { awaitHandler, callHandler } from "../components/base/user-function";

/** Calls a function of the user in its context, or throws when its test case is over */
export type HandlerCall = <T>(step: Step, handler: string, call: () => T) => T;

interface RunningFunction {
	step: Step;
	handler: string;
	done: Promise<unknown>;
}

export class HandlerWatch {
	private readonly active = new Set<RunningFunction>();
	private readonly called = new Set<Step>();
	private readonly watched = new Set<Step>();

	constructor(private readonly invoke: HandlerCall) {}

	/** Put the watch around every function of the handlers of a step */
	add(step: Step): void {
		for (const { type, params } of step.handlers) {
			if (typeof params !== "object" || params === null) continue;
			const fields = params as Record<string, unknown>;
			for (const [name, value] of Object.entries(fields)) {
				if (typeof value !== "function") continue;
				this.watched.add(step);
				fields[name] = (...args: unknown[]) => this.call(step, type, () => callHandler(() => value(...args)));
			}
		}
	}

	/** Functions that have not returned yet */
	get running(): readonly RunningFunction[] {
		return [...this.active];
	}

	/** Whether a function of the step was called; undefined when it has none */
	wasCalled(step: Step): boolean | undefined {
		return this.watched.has(step) ? this.called.has(step) : undefined;
	}

	private call(step: Step, handler: string, call: () => unknown): unknown {
		this.called.add(step);
		const result = this.invoke(step, handler, call);
		if (!isThenable(result)) return result;

		const work = awaitHandler(result);
		const entry: RunningFunction = { step, handler, done: work.catch(() => {}) };
		this.active.add(entry);
		entry.done.then(() => this.active.delete(entry));
		return work;
	}
}

export function isThenable(value: unknown): value is PromiseLike<unknown> {
	return typeof value === "object" && value !== null && "then" in value && typeof value.then === "function";
}
