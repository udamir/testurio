/**
 * Ctrl+C in a process with tests, when `testurio run` has started it. A terminal sends the signal to all processes,
 * and Node would end this one before its cleanup. The command ends it.
 */

import type { ScenarioSession } from "testurio/internal";
import { commandSettings } from "./vitest-api";

const SIGNALS = ["SIGINT", "SIGTERM"] as const;
type Signal = (typeof SIGNALS)[number];

const sessions = new Set<ScenarioSession>();
let needsCleanup = false;

/** Must be called when a file is loaded, before a component starts. The handler stays when the file is over. */
export function ignoreSignals(): void {
	if (!commandSettings()) return;
	for (const signal of SIGNALS) {
		// By the name: without isolation this module may be loaded again for each file
		for (const other of process.listeners(signal)) if (other.name === ignore.name) process.off(signal, other);
		process.on(signal, ignore);
	}
}

const ignore = function ignoredByTesturio(signal: Signal): void {
	// Vitest cancels the test that runs. This is for a signal while a scenario starts or stops
	for (const session of sessions) session.cancel(new Error("The test run was aborted by the user."));
	// Vitest itself ends a process with SIGTERM when its work is done, and waits for the end
	if (signal !== "SIGTERM" || needsCleanup) return;
	process.off(signal, ignore);
	process.kill(process.pid, signal);
};

/** True from the first start of a component until the kept ones have stopped */
export function setNeedsCleanup(value: boolean): void {
	needsCleanup = value;
}

/** @returns To be called when the session has stopped */
export function cancelOnSignal(session: ScenarioSession): () => void {
	sessions.add(session);
	return () => void sessions.delete(session);
}
