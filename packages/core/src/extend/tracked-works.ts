/** Work that modules give to track(), and what becomes of its errors */

import type { Step } from "../components/base/step.types";
import { createWarning, type TestWarning } from "../errors/create-error";
import { describeError, plainMessage } from "../execution/test-failure";
import { DRAIN_LIMIT, isEndedBy, patience, withLimit } from "../execution/time-limit";
import type { Life, TrackedWork } from "./life";

/** Who has a context: for messages, and for the work that it gives to track() */
export interface ContextOwner {
	name: string;
	signal: AbortSignal;
	works?: StepWorks;
	secretStep?: Step;
}

/** Work of a step of init() or stop(): the step waits for it, because nobody else does */
export class StepWorks {
	private readonly all: Promise<unknown>[] = [];
	private isOver = false;

	/** Returns false when the step waits no more */
	add(work: Promise<unknown>): boolean {
		if (this.isOver) return false;
		// The step tells of the error, but maybe later
		work.catch(() => {});
		this.all.push(work);
		return true;
	}

	/** Ends the work that is too slow, and returns false then. `own`: ends what the step has started */
	async settle(own: AbortController): Promise<boolean> {
		const slow = new Error("still running");
		try {
			await withLimit(this.settled(), patience(DRAIN_LIMIT), () => slow);
			return true;
		} catch (error) {
			// Also so that the step tells it, and nobody else
			own.abort(error);
			if (error === slow) return false;
			throw error;
		}
	}

	private async settled(): Promise<void> {
		// Work may start more of it
		for (let count = -1; count < this.all.length; ) {
			count = this.all.length;
			await Promise.all(this.all);
		}
	}

	/** Returns what the step has waited for */
	end(): readonly Promise<unknown>[] {
		this.isOver = true;
		return this.all;
	}
}

/** Tells when work has failed: as a failure, or only as a finding when `signal` was aborted before */
export async function follow(
	life: Life,
	given: Promise<unknown>,
	{ name, signal, works }: ContextOwner,
	tell: (error: unknown, isFailure: boolean) => void
): Promise<void> {
	const work: TrackedWork = { method: name, isTold: false };
	// Given after the end, for example by a timer: told like every other late error. Not that of a failed step of init()
	const isLate = signal.aborted && !works;
	life.works.add(work);
	try {
		await given;
	} catch (error) {
		// Most libraries say only that the signal has ended them
		if (isEndedBy(signal, error)) return;
		if (isLate || !signal.aborted) tell(error, true);
		else if (!work.isTold || life.phase === "over") tell(error, false);
	} finally {
		life.works.delete(work);
	}
}

export function slowWork(module: string, method: string, when: string): TestWarning {
	const reason = `the work that it gave to track() did not end ${when}`;
	return createWarning("WARN_MODULE_FAILED", { module, method, reason });
}

/** The step or the test case had ended already, so this is no failure any more */
export function lateFailure(module: string, method: string, error: unknown): TestWarning {
	const reason = `the work that it gave to track() failed after signal was aborted: ${plainMessage(describeError(error).error)}`;
	return createWarning("WARN_MODULE_FAILED", { module, method, reason });
}
