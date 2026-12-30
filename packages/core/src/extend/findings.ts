/** What a component finds outside of its steps, and what of it no result has told when the scenario ends */

import { createWarning, type TestWarning } from "../errors/create-error";
import type { ErrorDetails } from "../errors/render";
import type { Life } from "./life";

export class Findings {
	/** With the words that say when it came */
	private readonly errors = new Map<Error, string>();
	private readonly warnings = new Set<TestWarning>();
	/** Names of the test cases that have ended */
	private readonly ended = new Map<string, string>();
	/** The scenario has given its result, so only Node can tell more */
	isReported = false;

	/** @param place - The component, for the texts */
	constructor(private readonly place: () => ErrorDetails) {}

	/** A scenario begins to use the component */
	begin(): void {
		this.isReported = false;
	}

	end(testCaseId: string, name = ""): void {
		this.ended.set(testCaseId, name);
	}

	/** For the result of the test case, or of the run when that is known already */
	warn({ phase, testCase, warnings }: Life, warning: TestWarning): void {
		const told =
			phase === "over" && testCase
				? { ...warning, message: `${warning.message} (after the end of test case "${testCase.name}")` }
				: warning;
		if (this.isReported) {
			process.emitWarning(told.message, { code: told.code });
			return;
		}
		warnings.push(told);
		this.warnings.add(told);
	}

	/** @param name - Of the test case while it runs. Returns false when no result can tell the error any more */
	add(error: Error, testCaseId?: string, name = testCaseId && this.ended.get(testCaseId)): boolean {
		const when = name === undefined ? "while no test case ran" : `after the end of test case "${name}"`;
		if (this.isReported) {
			process.emitWarning(this.lateError(error, when).message, { code: "WARN_LATE_ERROR" });
			return false;
		}
		this.errors.set(error, when);
		return true;
	}

	/** They are in a result */
	noteTold(found: ReadonlyArray<Error | TestWarning>): void {
		for (const one of found) {
			if (one instanceof Error) this.errors.delete(one);
			else this.warnings.delete(one);
		}
	}

	/** What is left, for the result of the run */
	take(): readonly TestWarning[] {
		const all = [...this.warnings, ...[...this.errors].map(([error, when]) => this.lateError(error, when))];
		this.warnings.clear();
		this.errors.clear();
		this.isReported = true;
		return all;
	}

	private lateError(error: Error, when: string): TestWarning {
		return createWarning("WARN_LATE_ERROR", { ...this.place(), when, reason: error.message });
	}
}
