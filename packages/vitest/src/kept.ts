/**
 * Components with a `lifetime`: they stop at the end of the file or of the process, and "run" needs one
 * process for all files.
 */

import { appendFileSync } from "node:fs";
import { stopKept } from "testurio";
import type { Component } from "testurio/internal";
import { vitestError } from "./errors";
import { setNeedsCleanup } from "./stop-signals";
import { commandSettings, reporterSettings, test, workerSettings } from "./vitest-api";

/** Fixtures of a file and of a process end after all hooks of the user */
const withKept = test
	// biome-ignore lint/correctness/noEmptyPattern: Vitest reads the names of the fixtures from the source text
	.extend("keptOfRun", { scope: "worker" }, ({}, { onCleanup }) => {
		const file = commandSettings()?.lateErrorsFile;
		setNeedsCleanup(true);
		onCleanup(async () => {
			// Not thrown: the run is over, and whether Vitest still sees an error depends on the load of the computer
			for (const { message } of await stopKept("run")) {
				// The command reads the file when all processes have ended. Plain Vitest has no exit code for this.
				if (file) appendFileSync(file, `${JSON.stringify(message)}\n`);
				else process.stderr.write(`${message}\n`);
			}
			setNeedsCleanup(false);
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

const ADD_LINES = 'add these lines to "test" in vitest.config.ts';

/**
 * Why a component cannot run until the end of all files. The reporter knows all files of the run. Without it the first
 * process may start the component, and a later one may not.
 */
export function checkKept({ kind, name }: Component): Error | undefined {
	const oneProcess = reporterSettings()?.oneProcess;
	if (oneProcess) return undefined;
	const settings = workerSettings();
	if (oneProcess === undefined && (!settings || settings.worker === 1)) return undefined;
	const { isolate = true, maxWorkers = 1, pool = "" } = settings ?? {};
	// These pools load the modules again for each file, whatever `isolate` says
	const isVm = pool.startsWith("vm");
	const component = { componentType: kind, component: name };
	const sharing = { isolation: "isolate: false,", pool: isVm ? 'pool: "forks",' : undefined };
	const forVitest = { ...sharing, parallelism: "fileParallelism: false," };
	const isCommand = commandSettings() !== undefined;
	if (maxWorkers > 1) {
		const fix = isCommand ? "use --no-parallel" : `use \`testurio run\` without --parallel, or ${ADD_LINES}`;
		return vitestError("ERR_KEPT_PARALLEL", { ...component, fix, ...(isCommand ? {} : forVitest) });
	}
	if (isolate || isVm) {
		const fix = isCommand ? ADD_LINES : `use \`testurio run\`, or ${ADD_LINES}`;
		return vitestError("ERR_KEPT_ISOLATED", { ...component, fix, ...(isCommand ? sharing : forVitest) });
	}
	return oneProcess === undefined ? undefined : vitestError("ERR_KEPT_PROCESSES", component);
}
