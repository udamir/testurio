/**
 * What a module may do at the end of init() and of a test case: how long it takes, and which files it attaches.
 */

import { existsSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { Component } from "../components/base/base.types";
import type { Step } from "../components/base/step.types";
import { isObject } from "../errors/checks";
import { createWarning, type TestWarning } from "../errors/create-error";
import { describeValue } from "../errors/shorten";
import type { ResultAttachment } from "../execution/execution.types";
import { describeError, plainMessage } from "../execution/test-failure";
import { withLimit } from "../execution/time-limit";

/** Work of track(), with the method that has given it */
export interface TrackedWork {
	method: string;
	/** That it did not end. Then its error is no news */
	isTold: boolean;
}

/** The life of a component in one test case, in init() or in stop() */
export class Life {
	/** closing: its part is being closed. over: its result is known */
	phase: "open" | "closing" | "over" = "open";
	/** Aborted when it ends */
	readonly end = new AbortController();
	/** What hooks have named with `as` */
	readonly names = new Map<string, object>();
	/** What track() has got and what has not ended */
	readonly works = new Set<TrackedWork>();
	/** Its own part, from the first own() on */
	opening?: Promise<unknown>;
	/** When it is open. With the state that it was opened with: the component may have stopped, or started again, before it closes */
	opened?: { own: unknown; state: unknown };
	readonly steps: Step[] = [];
	readonly warnings: TestWarning[] = [];
	/** @param testCase - Without it: init(), stop() or the component itself */
	constructor(readonly testCase?: { readonly id: string; readonly name: string }) {}
}

/** One limit for several works. The time of those that run at once counts once. */
export class SharedLimit {
	private used = 0;
	private running = 0;
	private busySince = 0;

	/** @param total - In ms; undefined and 0 mean no limit */
	constructor(private readonly total: number | undefined) {}

	/** @param kept - Part of the limit (0 to 1) that later work still needs */
	async run<T>(work: () => Promise<T>, kept = 0): Promise<T> {
		// 0 would mean no limit
		const left = this.total && Math.max(1, Math.round(this.total * (1 - kept) - this.used));
		if (this.running === 0) this.busySince = performance.now();
		this.running++;
		try {
			return await withLimit(work(), left, () => new Error(`no answer within ${left} ms`));
		} finally {
			this.running--;
			if (this.running === 0) this.used += performance.now() - this.busySince;
		}
	}
}

/** Box "box", as messages name it */
export function moduleName({ kind, name }: Component): string {
	return `${kind} "${name}"`;
}

/** WARN_MODULE_FAILED for what a function of the module has thrown */
export function moduleFailed(module: string, method: string, cause: unknown): TestWarning {
	const reason = plainMessage(describeError(cause).error);
	return createWarning("WARN_MODULE_FAILED", { module, method, reason });
}

export interface PresentFiles {
	/** Those that a report can show */
	files: ResultAttachment[];
	/** One for each other entry */
	warnings: TestWarning[];
}

/** @param given - What a function of the module has returned. In JavaScript it can be anything */
export function presentFiles(module: string, method: string, given: unknown): PresentFiles {
	const present: PresentFiles = { files: [], warnings: [] };
	const warn = (reason: string) =>
		present.warnings.push(createWarning("WARN_MODULE_FAILED", { module, method, reason }));
	const entries: unknown = given ?? [];
	if (!Array.isArray(entries)) {
		warn(`the files must be a list, not ${describeValue(entries)}`);
		return present;
	}
	for (const entry of entries) {
		if (!isAttachment(entry)) {
			warn(wrongShape(entry));
			continue;
		}
		const problem = problemOf(entry);
		if (problem === undefined) present.files.push(entry);
		else warn(problem);
	}
	return present;
}

const FIELDS = ["name", "contentType", "path"] as const;

function isAttachment(value: unknown): value is ResultAttachment {
	return isObject(value) && FIELDS.every((field) => typeof value[field] === "string");
}

function wrongShape(value: unknown): string {
	if (!isObject(value)) return `a file must be an object with ${FIELDS.join(", ")}, not ${describeValue(value)}`;
	const missing = FIELDS.filter((field) => typeof value[field] !== "string");
	return `its file ${describeValue(value.name)} has no text as ${missing.join(", ")}`;
}

function problemOf({ name, path }: ResultAttachment): string | undefined {
	if (!isAbsolute(path)) return `the path of its file "${name}" is not absolute: ${path}`;
	if (!existsSync(path)) return `its file "${name}" is not there: ${path}`;
	return statSync(path).isFile() ? undefined : `its file "${name}" is no file: ${path}`;
}

/** The function that gives it has ended already */
export function lateFile(module: string, method: string, { name, path }: ResultAttachment): TestWarning {
	return moduleFailed(module, method, new Error(`its file "${name}" came after the end of this call: ${path}`));
}

/** What a function of a module gave, with the names for messages */
export interface FromModule {
	module: string;
	method: string;
}
/** The files that steps have attached since the last call, in the order of the steps */
export function takeStepFiles(
	steps: readonly Step[],
	warnings: TestWarning[]
): Array<FromModule & { file: ResultAttachment }> {
	return steps.flatMap(({ component, type: method, attachments }) => {
		const module = moduleName(component);
		const present = presentFiles(module, method, attachments?.splice(0));
		warnings.push(...present.warnings);
		return present.files.map((file) => ({ module, method, file }));
	});
}
