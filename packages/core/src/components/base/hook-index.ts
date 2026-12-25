/**
 * Hooks of a component, found by id, step, test case or message type without a scan of all of them.
 */

import type { Hook } from "./hook.types";

export type HookMatcher = ((message: unknown) => boolean) & {
	/** The only message types that the matcher can accept; without them it is asked for every message */
	messageTypes?: readonly string[];
	/** Without `messageTypes`: how all types begin that the matcher can accept. It ends with a slash. */
	typePrefix?: string;
};

/** Tell the index which message types a matcher can accept */
export function typedMatcher(
	messageTypes: readonly string[],
	isMatch: (message: unknown) => boolean
): (message: unknown) => boolean {
	return Object.assign((message: unknown) => isMatch(message), { messageTypes });
}

/** Sets keep the order of declaration, and a hook can be removed while one of them is read */
type HookSet = Set<Hook>;

const NONE: ReadonlySet<Hook> = new Set();

export class HookIndex implements Iterable<Hook> {
	private lastOrder = 0;
	/** Hooks that take part in matching */
	private readonly active: HookSet = new Set();
	private readonly ids = new Map<string, Hook>();
	private readonly steps = new Map<string, Hook>();
	private readonly testCases = new Map<string | undefined, HookSet>();
	private readonly types = new Map<string, HookSet>();
	/** Hooks with a route: `GET /users/` for `GET /users/{id}` */
	private readonly prefixes = new Map<string, HookSet>();
	/** Hooks that answer all messages of a kind, by their `answerKey` */
	private readonly answers = new Map<string, HookSet>();
	/** Hooks with a function as type */
	private readonly anyType: HookSet = new Set();

	[Symbol.iterator](): IterableIterator<Hook> {
		return this.active[Symbol.iterator]();
	}

	add(hook: Hook): void {
		hook.order = ++this.lastOrder;
		this.active.add(hook);
		this.ids.set(hook.id, hook);
		if (!this.steps.has(hook.stepId)) this.steps.set(hook.stepId, hook);
		addTo(this.testCases, hook.testCaseId, hook);
		if (hook.answerKey !== undefined) addTo(this.answers, hook.answerKey, hook);
		if (hook.messageTypes) for (const type of hook.messageTypes) addTo(this.types, type, hook);
		else if (hook.typePrefix !== undefined) addTo(this.prefixes, hook.typePrefix, hook);
		else this.anyType.add(hook);
	}

	byId(id: string): Hook | undefined {
		return this.ids.get(id);
	}

	byStepId(stepId: string): Hook | undefined {
		return this.steps.get(stepId);
	}

	/** The first hook that answers the same messages */
	byAnswerKey(key: string): Hook | undefined {
		return this.answers.get(key)?.values().next().value;
	}

	/** Test cases with hooks; undefined stands for init() */
	testCaseIds(): Iterable<string | undefined> {
		return this.testCases.keys();
	}

	/**
	 * Hooks that may match a message, in the order of declaration.
	 *
	 * @param type - Type of the message; without it every hook may match
	 * @param testCaseId - Only hooks of this test case and of init()
	 */
	candidates(type: string | undefined, testCaseId?: string): Iterable<Hook> {
		if (testCaseId !== undefined) {
			return this.merge(this.testCases.get(testCaseId) ?? NONE, this.testCases.get(undefined) ?? NONE);
		}
		if (type === undefined) return this.active;
		let hooks: Iterable<Hook> = this.anyType;
		for (const set of [this.types.get(type), ...this.withPrefixOf(type)]) {
			if (set) hooks = this.merge(set, hooks);
		}
		return hooks;
	}

	private withPrefixOf(type: string): HookSet[] {
		const found: HookSet[] = [];
		if (this.prefixes.size === 0) return found;
		for (let end = type.indexOf("/"); end !== -1; end = type.indexOf("/", end + 1)) {
			const hooks = this.prefixes.get(type.slice(0, end + 1));
			if (hooks) found.push(hooks);
		}
		return found;
	}

	/** Take a hook out of matching, but keep it for its step, which still has to read how it ended */
	retire(hook: Hook): void {
		this.active.delete(hook);
		this.anyType.delete(hook);
		for (const type of hook.messageTypes ?? []) removeFrom(this.types, type, hook);
		if (hook.typePrefix !== undefined) removeFrom(this.prefixes, hook.typePrefix, hook);
		if (hook.answerKey !== undefined) removeFrom(this.answers, hook.answerKey, hook);
	}

	remove(hook: Hook): void {
		this.retire(hook);
		this.ids.delete(hook.id);
		if (this.steps.get(hook.stepId) === hook) this.steps.delete(hook.stepId);
		removeFrom(this.testCases, hook.testCaseId, hook);
	}

	removeTestCase(testCaseId: string): void {
		for (const hook of this.testCases.get(testCaseId) ?? NONE) {
			if (!hook.persistent) this.remove(hook);
		}
	}

	clear(): void {
		for (const map of [this.ids, this.steps, this.testCases, this.types, this.prefixes, this.answers]) map.clear();
		this.active.clear();
		this.anyType.clear();
	}

	private *merge(first: Iterable<Hook>, second: Iterable<Hook>): Generator<Hook> {
		const [a, b] = [first[Symbol.iterator](), second[Symbol.iterator]()];
		let [nextA, nextB] = [a.next(), b.next()];
		while (!nextA.done || !nextB.done) {
			const takeA = nextB.done || (!nextA.done && (nextA.value.order ?? 0) < (nextB.value.order ?? 0));
			const hook = takeA ? nextA.value : nextB.value;
			if (hook && this.active.has(hook)) yield hook;
			if (takeA) nextA = a.next();
			else nextB = b.next();
		}
	}
}

function addTo<K>(map: Map<K, HookSet>, key: K, hook: Hook): void {
	const hooks = map.get(key);
	if (hooks) hooks.add(hook);
	else map.set(key, new Set([hook]));
}

function removeFrom<K>(map: Map<K, HookSet>, key: K, hook: Hook): void {
	const hooks = map.get(key);
	hooks?.delete(hook);
	if (hooks?.size === 0) map.delete(key);
}
