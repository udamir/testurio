/**
 * Hooks of a component, found by id, step, test case or message type without a scan of all of them.
 */

import type { Hook } from "./hook.types";

export type HookMatcher = ((message: unknown) => boolean) & {
	/** The only message types that the matcher can accept; without them it is asked for every message */
	messageTypes?: readonly string[];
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
	/** Hooks with a function as type, or with a route */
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
		if (!hook.messageTypes) this.anyType.add(hook);
		for (const type of hook.messageTypes ?? []) addTo(this.types, type, hook);
	}

	byId(id: string): Hook | undefined {
		return this.ids.get(id);
	}

	byStepId(stepId: string): Hook | undefined {
		return this.steps.get(stepId);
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
		const typed = this.types.get(type);
		return typed ? this.merge(typed, this.anyType) : this.anyType;
	}

	/** Take a hook out of matching, but keep it for its step, which still has to read how it ended */
	retire(hook: Hook): void {
		this.active.delete(hook);
		this.anyType.delete(hook);
		for (const type of hook.messageTypes ?? []) removeFrom(this.types, type, hook);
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
		for (const map of [this.ids, this.steps, this.testCases, this.types]) map.clear();
		this.active.clear();
		this.anyType.clear();
	}

	private *merge(first: ReadonlySet<Hook>, second: ReadonlySet<Hook>): Generator<Hook> {
		const [a, b] = [first.values(), second.values()];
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
