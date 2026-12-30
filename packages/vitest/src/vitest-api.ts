/**
 * Everything that the tests take from Vitest. No other file of the worker imports it, because a part of this is
 * experimental (`TestRunner`, `recordArtifact`) or not documented (`collectDuration`, the settings in a worker,
 * writing `task.location`).
 */

import { createRequire } from "node:module";
import { isObject, pathBelow } from "testurio/internal";
import type { RunnerTestFile, RunnerTestSuite, SuiteCollector, TestContext } from "vitest";
// A namespace: a name that another version does not have must not fail before the check of the version
import * as vitest from "vitest";
import type { CommandSettings, ResultArtifact, StepArtifact, TesturioSettings } from "./messages";
import { checkVersion } from "./version";

const manifest: unknown = createRequire(import.meta.url)("vitest/package.json");
checkVersion(isObject(manifest) ? String(manifest.version) : "an unknown version");

export const { afterAll, aroundAll, describe, test } = vitest;
export type Suite = RunnerTestSuite;
export type { TestContext };
export type RunningTest = TestContext["task"];
/** A test or a suite that Vitest knows */
export type Task = SuiteCollector["tasks"][number];
export type Mode = "run" | "only" | "skip";

/** Where a call of the user stands: in a describe(), or directly in the file */
export interface Position {
	suite?: Suite;
	file: RunnerTestFile;
}

export function currentPosition(): Position {
	const { suite, file } = vitest.TestRunner.getCurrentSuite();
	return { suite, file };
}

/** Names of a describe() and of those around it, as Vitest shows them. undefined: the call stands directly in the file */
export function pathOf(suite: Suite | undefined): string | undefined {
	return suite?.fullTestName || suite?.name;
}

/** The tests and suites that were added to the current describe() or file, in their order */
export function currentTasks(): Task[] {
	return vitest.TestRunner.getCurrentSuite().tasks;
}

/** Whether tests can no longer be added to this file */
export function isLoaded(file: RunnerTestFile): boolean {
	return vitest.TestRunner.getCurrentTest() !== undefined || file.collectDuration !== undefined;
}

/** Whether Vitest has found the task when it collected the tests of the file */
export function isCollected(task: Task): boolean {
	if (task.type === "collector") return false;
	for (let child: Exclude<Task, SuiteCollector> = task; ; ) {
		const parent: Suite = child.suite ?? child.file;
		if (!parent.tasks.some((other) => other === child)) return false;
		if (parent === child.file) return true;
		child = parent;
	}
}

/** Whether this test is going to run: no filter, `only` or `skip` has left it out */
export function isSelected({ mode }: Task): boolean {
	return mode === "run" || mode === "queued";
}

/** How Vitest has ended a test, with its hooks. undefined: it did not run, because a filter, `only` or `skip` left it out */
export function outcomeOf(task: Task): string | undefined {
	return "result" in task ? task.result?.state : undefined;
}

/**
 * Give a test that was just added the line of its test case, so that an editor finds it in the source text.
 * Only where Vitest has lines, and in the file of the test.
 */
export function locate(task: Task | undefined, place?: { file: string; line: number; column: number }): void {
	if (task?.type !== "test") return;
	// Vitest finds no line of the user for a test in a list, because it calls the function of a describe() later
	const own = task.location ?? currentPosition().suite?.location;
	if (!own) return;
	const isHere = place && pathBelow(place.file, task.file.filepath) === "";
	task.location = isHere ? { line: place.line, column: place.column } : own;
}

export interface WorkerSettings {
	isolate: boolean;
	maxWorkers: number;
	pool: string;
	/** From 1, in the order in which the workers of a run start */
	worker: number;
}

/** undefined when Vitest does not tell */
export function workerSettings(): WorkerSettings | undefined {
	const state: unknown = Reflect.get(globalThis, "__vitest_worker__");
	const config = isObject(state) && isObject(state.config) ? state.config : {};
	const { isolate, maxWorkers, pool } = config;
	const worker = Number(process.env.VITEST_WORKER_ID);
	if (typeof isolate !== "boolean" || typeof maxWorkers !== "number" || !worker) return undefined;
	return { isolate, maxWorkers, pool: String(pool), worker };
}

// ─── To the main process ───

/** What the reporter of testurio wants. undefined: there is none */
export function reporterSettings(): TesturioSettings | undefined {
	return vitest.inject("testurio");
}

/** What `testurio run` wants. undefined: Vitest was started in another way */
export function commandSettings(): CommandSettings | undefined {
	return vitest.inject("testurioCommand");
}

/**
 * Calls back when the user stops the run. A signal does not reach a thread, and maybe only the main process.
 *
 * @returns Ends it
 */
export function onUserCancel(callback: () => void): (() => void) | undefined {
	const state: unknown = Reflect.get(globalThis, "__vitest_worker__");
	if (!isObject(state) || typeof state.onCancel !== "function") return undefined;
	// Another reason is a failed test with --bail
	return state.onCancel((reason: unknown) => {
		if (reason === "keyboard-input") callback();
	});
}

/** Whether nobody else shows a warning on the terminal */
export function printsWarnings(): boolean {
	return !reporterSettings() || commandSettings()?.printsWarnings === true;
}

/** Number of the try that runs, from 1 */
export function currentAttempt({ result }: RunningTest): number {
	return (result?.attempts?.length ?? 0) + 1;
}

/** Rejects when it does not arrive */
export async function sendArtifact(task: RunningTest, artifact: StepArtifact | ResultArtifact): Promise<void> {
	const sent = await vitest.recordArtifact(task, artifact);
	// Vitest keeps it until the end of the file, with all payloads. Only the main process needs it.
	const index = task.artifacts.indexOf(sent);
	if (index >= 0) task.artifacts.splice(index, 1);
}

/**
 * Add a warning, or a file, to a test that runs. Vitest takes the line for it from the stack of the call. There the
 * test is not: both are known when it has ended. So the stack is replaced while the call reads it.
 *
 * @param places - Lines of a stack. Without one in the file of the test GitHub Actions shows nothing.
 */
export async function annotate(
	{ annotate }: Pick<TestContext, "annotate">,
	text: string,
	places: ReadonlyArray<string | undefined>,
	{ type = "warning", file }: { type?: string; file?: { path: string; contentType: string } } = {}
): Promise<void> {
	const { prepareStackTrace } = Error;
	Error.prepareStackTrace = () => ["Error", ...places.filter(Boolean)].join("\n");
	let sent: Promise<unknown>;
	try {
		sent = annotate(text, type, file);
	} finally {
		Error.prepareStackTrace = prepareStackTrace;
	}
	await sent;
}
