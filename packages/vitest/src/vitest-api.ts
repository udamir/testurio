/**
 * Everything that is taken from Vitest. No other file imports it, because a part of this is experimental
 * (`TestRunner`) or not documented (`collectDuration`, the settings in a worker, writing `task.location`).
 */

import { createRequire } from "node:module";
import { isObject, pathBelow } from "testurio/internal";
import type { RunnerTestFile, RunnerTestSuite, SuiteCollector } from "vitest";
// A namespace: a name that another version does not have must not fail before the check of the version
import * as vitest from "vitest";
import { vitestError } from "./errors";

checkVersion();

export const { afterAll, describe, test } = vitest;
export type Suite = RunnerTestSuite;
/** A test or a suite that Vitest knows */
export type Task = SuiteCollector["tasks"][number];
export type Mode = "run" | "only" | "skip";

function checkVersion(): void {
	const manifest: unknown = createRequire(import.meta.url)("vitest/package.json");
	const found = isObject(manifest) ? String(manifest.version) : "an unknown version";
	const [major, minor, patch] = found.split(/[.-]/).map(Number);
	if (major !== 5 || minor < 1 || (minor === 1 && patch < 1)) throw vitestError("ERR_VITEST_VERSION", { found });
}

/** Where a call of the user stands: in a describe(), or directly in the file */
export interface Position {
	suite?: Suite;
	file: RunnerTestFile;
}

export function currentPosition(): Position {
	const { suite, file } = vitest.TestRunner.getCurrentSuite();
	return { suite, file };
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
