/**
 * Errors that belong to no scenario: a file that does not load, a hook around scenarios, a promise that nobody waits
 * for, the end of a process. Without them a run that has failed would look good in the reporters of testurio.
 */

import { stripVTControlCharacters } from "node:util";
import { errorText, isSecretField, redactText, safeStringify } from "testurio/internal";
import type { TestModule, TestSuite, VerboseReporter } from "vitest/node";
import { type ErrorMessage, plainCopy } from "./messages";

/** As Vitest gives them to a reporter. `message` can be missing or anything, whatever its type says */
export type UnhandledErrors = Parameters<VerboseReporter["onTestRunEnd"]>[1];
type VitestError = UnhandledErrors[number];

/** What belongs to one file */
export interface OutsideRun {
	name: string;
	/** Missing when Vitest does not know it */
	file?: string;
	errors: ErrorMessage[];
}

const NO_FILE = "Errors without a test file";
const NO_MESSAGE = "Error without a message";
const PROCESS_ENDED = "The process of the test file has ended before its tests were over.";
/** Causes of causes: a cause can lead back to its error */
const MAX_CAUSES = 5;
/** Of an object that was thrown */
const MAX_BYTES = 1000;
/** What Vitest adds to an unhandled error */
const OWN_FIELDS = ["type", "name", "message", "stack", "stacks", "cause", "VITEST_TEST_NAME", "VITEST_TEST_PATH"];

/** Vitest writes "/" on every system, and starts at the root of the project */
export function fileOf({ relativeModuleId, project }: TestModule): string {
	return project.name ? `${project.name}: ${relativeModuleId}` : relativeModuleId;
}

/** For one run of Vitest */
export class OutsideErrors {
	private readonly told = new Set<string>();
	private readonly crashed = new Set<TestModule>();

	/** A scenario tells this error, because it did not run */
	tellError(module: TestModule, error: VitestError): void {
		this.told.add(keyOf(module, error));
	}

	/** A scenario tells that the process of its file has ended */
	tellCrash(module: TestModule): void {
		this.crashed.add(module);
	}

	/**
	 * Those that no scenario has told, each once, also when several tries of a test gave the same one.
	 *
	 * @param isCancelled - Files that did not end are left so on purpose
	 */
	collect(modules: readonly TestModule[], unhandled: UnhandledErrors, isCancelled: boolean): OutsideRun[] {
		const runs = new Map<string, OutsideRun & { keys: Set<string> }>();
		const add = (error: VitestError, file?: string) => {
			const name = file ?? NO_FILE;
			const run = runs.get(name) ?? { name, file, errors: [], keys: new Set() };
			runs.set(name, run);
			const { message, stack } = error;
			const key = JSON.stringify([message, stack]);
			if (!run.keys.has(key)) run.errors.push(messageOf(error));
			run.keys.add(key);
		};

		for (const module of modules) {
			for (const error of [...outsideOf(module)].flatMap((suite) => suite.errors())) {
				if (!this.told.has(keyOf(module, error))) add(error, fileOf(module));
			}
		}
		const ended = isCancelled ? [] : modules.filter(isUnfinished);
		const lost = new Set(ended.filter((module) => !this.crashed.has(module)));
		for (const error of unhandled) {
			// A blob has the end of a process without its text
			if (ended.length > 0 && isEmpty(error)) continue;
			const owners = ownersOf(error, modules);
			const isKnown = !error.VITEST_TEST_PATH && owners.some((module) => this.crashed.has(module));
			if (isKnown) continue;
			// Vitest does not tell the project
			add(error, owners.length > 1 ? owners[0].relativeModuleId : owners.map(fileOf)[0]);
			for (const module of owners) lost.delete(module);
		}
		for (const module of lost) add({ message: PROCESS_ENDED }, fileOf(module));
		return [...runs.values()].map(({ name, file, errors }) => ({ name, file, errors }));
	}
}

/** A file without a worker did not start, for example after --bail. Merged reports do not tell that a run was cancelled */
function isUnfinished(module: TestModule): boolean {
	return ["queued", "pending"].includes(module.state()) && module.diagnostic().workerId > 0;
}

/** The file and the describe() calls that belong to no scenario */
function* outsideOf(suite: TestModule | TestSuite): Generator<TestModule | TestSuite> {
	if (suite.meta().testurio) return;
	yield suite;
	for (const child of suite.children.suites()) yield* outsideOf(child);
}

/** One file, in several projects */
function ownersOf(error: VitestError, modules: readonly TestModule[]): TestModule[] {
	const { VITEST_TEST_PATH: path } = error;
	if (path) return modules.filter(({ moduleId }) => moduleId === path);
	// The end of a process: only its cause names the file
	const text = textOf(error);
	const named = modules.map(({ moduleId }) => moduleId).filter((moduleId) => text.includes(moduleId));
	// users.test.tsx has the path of users.test.ts in it
	const longest = Math.max(...named.map(({ length }) => length));
	return modules.filter(({ moduleId }) => named.includes(moduleId) && moduleId.length === longest);
}

function keyOf(module: TestModule, { message, stack }: VitestError): string {
	return JSON.stringify([module.id, message, stack]);
}

function isEmpty(error: VitestError): boolean {
	return !error.message && fieldsOf(error).length === 0;
}

function fieldsOf(error: VitestError): Array<[string, unknown]> {
	return Object.entries(error).filter(([name]) => !OWN_FIELDS.includes(name));
}

function messageOf(error: VitestError): ErrorMessage {
	const { name = "Error", stack, type } = error;
	const text = textOf(error);
	const message = typeof type === "string" ? `${type}: ${text}` : text;
	// Vite gives a syntax error with colours, also without a terminal
	return plainCopy({
		name,
		message: stripVTControlCharacters(message),
		stack: stack && stripVTControlCharacters(stack),
	});
}

/** With the causes */
function textOf(error: VitestError): string {
	const fields = fieldsOf(error);
	if (error.message || fields.length === 0) return errorText(withCauses(error, MAX_CAUSES));
	// An object that is no Error was thrown
	return safeStringify(Object.fromEntries(fields), { maxBytes: MAX_BYTES, hide: isSecretField, redact: redactText });
}

function withCauses({ message, cause }: VitestError, depth: number): Error {
	const options = cause && depth > 0 ? { cause: withCauses(cause, depth - 1) } : undefined;
	return new Error(String(message || NO_MESSAGE), options);
}
