/**
 * Components with a `lifetime` of "file" or "run": the first scenario that needs one starts it, and it
 * runs on between the scenarios until `stopKept()`.
 */

import { setImmediate as nextTurn } from "node:timers/promises";
import type { Component } from "../components/base/base.types";
import { stopGroups } from "../components/base/component-roles";
import { createError } from "../errors/create-error";
import { describeValue } from "../errors/shorten";
import type { TesturioError } from "../errors/testurio-error";
import { stopError } from "./test-failure";
import { withLimit } from "./time-limit";

interface Kept {
	/** Of the scenario that started it (ms), 0: no limit */
	stopTimeout: number;
	starting: Promise<void>;
	/** While a further scenario begins to use it. A stop waits for it. */
	resuming?: Promise<void>;
	stopping?: Promise<TesturioError | undefined>;
}

/** One list for each process, because the package may be loaded more than once */
const KEY = Symbol.for("testurio.kept-components");

function keptOnes(): Map<Component, Kept> {
	const known: unknown = Reflect.get(globalThis, KEY);
	if (known instanceof Map) return known;
	const kept = new Map<Component, Kept>();
	Reflect.set(globalThis, KEY, kept);
	return kept;
}

/** The kept components that run, or are about to */
export function keptComponents(): Component[] {
	return [...keptOnes().keys()];
}

/** Runs `start`, or `resume()` when the component runs already. One that has ended in the meantime starts again. */
export async function startKept(component: Component, stopTimeout: number, start: () => Promise<void>): Promise<void> {
	const kept = keptOnes();
	const known = kept.get(component);
	// An earlier start may go on after a cancel, and stopKept() may be stopping it
	if (known) await Promise.allSettled([known.starting, known.resuming, known.stopping]);
	if (known && kept.get(component) === known && component.isStarted()) {
		known.resuming = resume(component);
		return known.resuming;
	}

	const entry: Kept = { stopTimeout, starting: start() };
	kept.set(component, entry);
	try {
		await entry.starting;
	} catch (error) {
		if (kept.get(component) === entry) kept.delete(component);
		throw error;
	}
}

async function resume(component: Component): Promise<void> {
	// News about the end of a connection may wait to be read
	await nextTurn();
	await nextTurn();
	// Errors of the time before, and of what still runs since then
	component.clearUnhandledErrors?.();
	await component.resume?.();
}

/**
 * Stop the components that are kept with `lifetime`, for scripts that run scenarios without a test runner.
 *
 * @param lifetime - "file" stops only those of a file, "run" stops all
 * @returns The errors of components that did not stop. It never waits longer than their `stopTimeout`.
 */
export async function stopKept(lifetime: "file" | "run" = "run"): Promise<TesturioError[]> {
	if (lifetime !== "file" && lifetime !== "run") {
		throw createError("ERR_INVALID_ARGUMENT", {
			method: "stopKept",
			owner: "testurio",
			argument: "lifetime",
			expected: '"file" or "run"',
			received: describeValue(lifetime),
		});
	}
	const due = keptComponents().filter((component) => lifetime === "run" || component.lifetime === "file");
	const errors: TesturioError[] = [];
	for (const group of stopGroups(due)) {
		const outcomes = await Promise.all(group.map(stopOne));
		errors.push(...outcomes.filter((error) => error !== undefined));
	}
	return errors;
}

/** Resolves when a stop of this component that is under way has ended */
export async function stopOfKept(component: Component): Promise<void> {
	await keptOnes().get(component)?.stopping;
}

async function stopOne(component: Component): Promise<TesturioError | undefined> {
	const kept = keptOnes();
	const entry = kept.get(component);
	if (!entry) return undefined;
	const { stopTimeout } = entry;
	const stop = async () => {
		// It runs also when another scenario could not begin to use it
		await Promise.allSettled([entry.starting, entry.resuming]);
		if (component.isStarted()) await component.stop();
	};
	entry.stopping ??= withLimit(stop(), stopTimeout, () => new Error(`no answer within ${stopTimeout} ms`))
		.then(
			() => undefined,
			(error) => stopError(component, error)
		)
		.finally(() => kept.delete(component));
	return entry.stopping;
}
