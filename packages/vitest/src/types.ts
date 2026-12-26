import type { TestCaseBuilder } from "testurio";

/** What a function returns that is not async. A step may be returned, as in `(t) => t.use(db).exec(...)`. */
export type SyncResult =
	// biome-ignore lint/suspicious/noConfusingVoidType: a function without a return value
	void | null | undefined | string | number | bigint | boolean | symbol | (object & { then?: never });

/** Declares the steps of a test case, of `init` or of `stop`. It runs when the test runs, and is not async. */
export type StepDeclaration = (test: TestCaseBuilder) => SyncResult;

/** The two do not go together: after a failure there are later test cases only in a sequence */
export type DescribeOptions =
	| {
			/** Its test cases run at the same time. Default false */
			concurrent?: boolean;
			stopOnFailure?: false;
	  }
	| {
			concurrent?: false;
			/** A failed test case skips the later ones. Default false */
			stopOnFailure?: boolean;
	  };
