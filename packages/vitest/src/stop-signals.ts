/**
 * Ctrl+C and SIGTERM in a process with tests, when `testurio run` has started it. The command gets the signal, and
 * Vitest tells every process and thread that the run is cancelled.
 */

import type { ScenarioSession } from "testurio/internal";
import { commandSettings, onUserCancel } from "./vitest-api";

const SIGNALS = ["SIGINT", "SIGTERM"] as const;
type Signal = (typeof SIGNALS)[number];

const sessions = new Set<ScenarioSession>();
const reason = () => new Error("The test run was aborted by the user.");
let needsCleanup = false;
let isCancelled = false;
let stopListening: (() => void) | undefined;

/**
 * Must be called when a file is loaded, before a component starts. The handlers stay when the file is over.
 *
 * @param stopWithoutScenario - The run is cancelled while no scenario runs, for example when a later file never ends
 * to load
 */
export function ignoreSignals(stopWithoutScenario: () => void): void {
	if (!commandSettings()) return;
	stopListening?.();
	stopListening = onUserCancel(() => {
		isCancelled = true;
		if (sessions.size === 0) stopWithoutScenario();
		// Vitest cancels only the test that runs, not a start or a stop
		for (const session of sessions) session.cancel(reason());
	});
	for (const signal of SIGNALS) {
		// By the name: without isolation this module may be loaded again for each file
		for (const other of process.listeners(signal)) if (other.name === ignore.name) process.off(signal, other);
		process.on(signal, ignore);
	}
}

/** A terminal sends the signal to all processes, and Node would end this one before its cleanup */
const ignore = function ignoredByTesturio(signal: Signal): void {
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
	if (isCancelled) session.cancel(reason());
	return () => void sessions.delete(session);
}
