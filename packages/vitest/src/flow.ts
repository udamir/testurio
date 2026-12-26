/**
 * The test cases of a `test.describe()` with `stopOnFailure`.
 */

import { prefixed } from "./failure";

export interface Member {
	name: string;
	/** Marked with test.skip(): it does not run, and the others do not wait for it */
	isSkipped: boolean;
	/** Returns why it failed */
	run(signal: AbortSignal): Promise<Error | undefined>;
}

export class Flow {
	private readonly members: Member[] = [];
	private readonly passed = new Set<Member>();
	/** The test that failed last. Its own retry still runs. */
	private failed?: Member;

	constructor(private readonly name: string) {}

	add(member: Member): void {
		this.members.push(member);
	}

	/** Why a test does not run */
	skipNote(member: Member): string | undefined {
		return this.failed && this.failed !== member ? `"${this.failed.name}" failed` : undefined;
	}

	/** Runs a test, and before it those that a filter has left out */
	async run(member: Member, signal: AbortSignal): Promise<Error | undefined> {
		const error = (await this.runEarlier(member, signal)) ?? (await member.run(signal));
		this.failed = error && member;
		if (!error) this.passed.add(member);
		return error;
	}

	private async runEarlier(member: Member, signal: AbortSignal): Promise<Error | undefined> {
		for (const earlier of this.members.slice(0, this.members.indexOf(member))) {
			if (earlier.isSkipped || this.passed.has(earlier)) continue;
			const error = await earlier.run(signal);
			if (error) {
				return prefixed(error, `"${earlier.name}", which runs before "${member.name}" in "${this.name}", failed: `);
			}
			this.passed.add(earlier);
		}
		return undefined;
	}
}
