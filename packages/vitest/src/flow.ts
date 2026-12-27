/**
 * The test cases of a `test.describe()` with `stopOnFailure`.
 */

import { prefixed, setFrames } from "./failure";
import type { TryContext } from "./try-report";

export interface Member {
	name: string;
	/** Marked with test.skip(): it does not run, and the others do not wait for it */
	isSkipped: boolean;
	/** What Vitest says after its own test and all hooks. undefined: its test was left out, for example by a filter */
	outcome(): string | undefined;
	/** Returns why it failed. The context is that of the test in Vitest, also when this one runs inside of a later one. */
	run(context: TryContext): Promise<Error | undefined>;
}

export class Flow {
	private readonly members: Member[] = [];
	/** They have run inside of a later one */
	private readonly passed = new Set<Member>();

	constructor(private readonly name: string) {}

	add(member: Member): void {
		this.members.push(member);
	}

	/** Why a test does not run */
	skipNote(member: Member): string | undefined {
		const failed = this.before(member).find((earlier) => earlier.outcome() === "fail");
		return failed && `"${failed.name}" failed`;
	}

	/** Runs a test, and before it those that a filter has left out */
	async run(member: Member, context: TryContext): Promise<Error | undefined> {
		for (const earlier of this.before(member)) {
			if (earlier.isSkipped || earlier.outcome() || this.passed.has(earlier)) continue;
			// Vitest counts expect.soft() for the test that is running, and testurio does not see it
			const error = (await earlier.run(context)) ?? (member.outcome() === "fail" ? softError() : undefined);
			if (error) {
				return prefixed(error, `"${earlier.name}", which runs before "${member.name}" in "${this.name}", failed: `);
			}
			this.passed.add(earlier);
		}
		return member.run(context);
	}

	private before(member: Member): Member[] {
		return this.members.slice(0, this.members.indexOf(member));
	}
}

/** Vitest shows the failed check itself, with its line */
function softError(): Error {
	const error = new Error("an expect.soft() of Vitest");
	setFrames(error, []);
	return error;
}
