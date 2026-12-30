/**
 * What becomes of one message.
 */

import type { UsageError } from "../../errors/testurio-error";
import type { Hook } from "./hook.types";
import type { Step } from "./step.types";

/** Result of the handlers of a hook */
export type HookDecision<T> =
	/** No handler decided or changed anything */
	| { decision: "none"; message: T }
	/** A handler changed the message */
	| { decision: "forward"; message: T }
	| { decision: "answer"; answer: unknown }
	| { decision: "drop" };

/** Result of the hooks of a message. `failed` when an error in one of them did not decide, but was recorded. */
export type HookOutcome<T> = HookDecision<T> & { failed?: boolean };

export interface DispatchOptions {
	/** Only hooks of this test case and of init(). Without it the test case of the message is not known. */
	testCaseId?: string;
	/** Hooks of two test cases may not both take the message. Default: `exclusiveHooks` of the component. */
	exclusive?: boolean;
	/** A transform decides as well, because its result is sent on. Default false. */
	proxy?: boolean;
	/** Names that a hook can use for the message, when these are others than its type */
	names?: readonly string[];
	/** When the message arrived, on the clock of performance.now(), if it had to wait since then. Default: now. */
	arrivedAt?: number;
	/** The message is for every test case that runs, so a wait of each one gets it. Default: only the first wait. */
	isForAll?: boolean;
	/** Further condition of the component, for example the connection */
	accepts?: (hook: Hook) => boolean;
}

/** Hooks that take a message, chosen by `BaseComponent.dispatch()` */
export interface Dispatch {
	/** All of them in the order in which they run: hooks of the test case, then those of init() */
	hooks: readonly Hook[];
	/** The only one whose answer, drop or, in a proxy, transform counts. It may be the wait. */
	deciding?: Hook;
	/** `on...` hooks that only look at the message */
	observers: readonly Hook[];
	/** The first wait step that was still open. With `isForAll` others in `hooks` get the message too */
	wait?: Hook;
	/** ERR_OVERLAPPING_MOCK, already reported to both test cases. No hook gets the message. */
	overlap?: UsageError;
}

/** What a component may know about the test case that runs a step */
export interface StepContext {
	/** Aborted when the test case ends */
	signal?: AbortSignal;
	/** All steps of the test case, for messages that name another one by its number */
	steps?: readonly Step[];
}
