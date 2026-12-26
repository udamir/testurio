/**
 * Components with a `lifetime`: they stop at the end of the file or of the process, and "run" needs one
 * process for all files.
 */

import { stopKept } from "testurio";
import type { Component } from "testurio/internal";
import { vitestError } from "./errors";
import { test, workerSettings } from "./vitest-api";

/** Fixtures of a file and of a process end after all hooks of the user */
const withKept = test
	// biome-ignore lint/correctness/noEmptyPattern: Vitest reads the names of the fixtures from the source text
	.extend("keptOfRun", { scope: "worker" }, ({}, { onCleanup }) => {
		onCleanup(async () => {
			// Not thrown: the run is over, and whether Vitest still sees an error depends on the load of the computer
			for (const { message } of await stopKept("run")) process.stderr.write(`${message}\n`);
		});
		return true;
	})
	// biome-ignore lint/correctness/noEmptyPattern: as above
	.extend("keptOfFile", { scope: "file" }, ({}, { onCleanup }) => {
		onCleanup(async () => throwAll(await stopKept("file")));
		return true;
	});

/** Runs before the tests of the current describe() or file. What `start` starts and keeps is stopped at the right time. */
export function beforeTests(start: () => Promise<void>): void {
	withKept.beforeAll(({ keptOfRun: _run, keptOfFile: _file }) => start(), 0);
}

/** Vitest shows each of them */
export function throwAll(errors: readonly unknown[]): void {
	if (errors.length > 1) throw new AggregateError(errors);
	if (errors.length === 1) throw errors[0];
}

/** Why a component cannot run until the end of all files. The first process of a run may start it. */
export function checkKept({ kind, name }: Component): Error | undefined {
	const settings = workerSettings();
	if (!settings || settings.worker === 1) return undefined;
	const { isolate, maxWorkers, pool } = settings;
	// These pools load the modules again for each file, whatever `isolate` says
	const isVm = pool.startsWith("vm");
	if (!isolate && maxWorkers === 1 && !isVm) return undefined;
	return vitestError(maxWorkers > 1 ? "ERR_KEPT_PARALLEL" : "ERR_KEPT_ISOLATED", {
		componentType: kind,
		component: name,
		pool: isVm ? 'pool: "forks",' : undefined,
	});
}
