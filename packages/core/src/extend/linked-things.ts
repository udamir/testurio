/** Things that events come from, for example connections, with the names that hooks give them: `as`, `from` and from() */

import { Deadline, patience } from "../execution/time-limit";
import { createDeferred } from "../utils";
import type { Life } from "./life";

/** How long from() waits for a hook to give the name (ms) */
const NAME_LIMIT = 5000;

/** What a hook says about the thing that an event comes from */
export interface Link {
	as?: string;
	from?: string | object;
}

/** The hooks with `as` that take the event that comes in now */
export class Receivers {
	private readonly keys = new Set<string>();
	/** The test case that gives the name */
	private testCaseId?: string;

	/**
	 * One thing is for one on... hook and one wait, so that two names are for two things. A name also claims the thing:
	 * of two test cases that wait for a connection each gets its own.
	 */
	take(testCaseId: string | undefined, mode: string, matches: () => boolean): boolean {
		const key = `${testCaseId} ${mode}`;
		const isOther = testCaseId && this.testCaseId && testCaseId !== this.testCaseId;
		if (isOther || this.keys.has(key) || !matches()) return false;
		this.keys.add(key);
		this.testCaseId ??= testCaseId;
		return true;
	}
}

export class LinkedThings {
	/** The test case that has given the thing a name */
	private readonly owners = new WeakMap<object, Life>();
	/** Those that have ended. Their names are free again */
	private readonly over = new WeakSet<object>();
	private changed = createDeferred<void>();

	/** @param common - Names that hooks of init() have given. Every test case may use them */
	constructor(private readonly common: () => Life | undefined) {}

	/** The test case that alone gets its events, because it has a name for it */
	ownerOf(thing: object | undefined): Life | undefined {
		const owner = thing && this.owners.get(thing);
		return owner?.phase === "over" ? undefined : owner;
	}

	/** Whether a hook of this test case takes something that comes from this thing */
	accepts({ as, from }: Link, thing: object | undefined, life: Life): boolean {
		if (typeof from === "string" ? !thing || this.find(from, life) !== thing : from && from !== thing) return false;
		if (as === undefined || !thing) return true;
		// A name is for one thing at a time
		const last = life.names.get(as);
		return !this.over.has(thing) && (!last || last === thing || this.over.has(last));
	}

	name(as: string | undefined, thing: object | undefined, life: Life): void {
		if (as === undefined || !thing) return;
		life.names.set(as, thing);
		if (life.testCase && !this.ownerOf(thing)) this.owners.set(thing, life);
		this.changed.resolve();
		this.changed = createDeferred();
	}

	/** No event of it comes any more */
	end(thing: object): void {
		this.over.add(thing);
	}

	find(name: string, life: Life): object | undefined {
		return life.names.get(name) ?? this.common()?.names.get(name);
	}

	/** Waits until a hook has given the name */
	async get(name: string, life: Life, onLimit: () => Error): Promise<object> {
		const deadline = new Deadline(patience(NAME_LIMIT), onLimit, life.end.signal);
		try {
			for (;;) {
				const found = this.find(name, life);
				if (found) return found;
				const { promise } = this.changed;
				await deadline.race(() => promise);
			}
		} finally {
			deadline.end();
		}
	}
}
