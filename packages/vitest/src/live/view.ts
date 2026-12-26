/**
 * Whether the running test cases are shown while they run.
 */

/** "live": running test cases and their steps at the end of the terminal. "plain": only lines that stay */
export type ReporterView = "auto" | "live" | "plain";

export const VIEWS: readonly ReporterView[] = ["auto", "live", "plain"];

/** What the view needs of `process.stdout` */
export interface TerminalSize {
	isTTY?: boolean;
	rows?: number;
	columns?: number;
}

/** With less only one line fits */
export const MIN_ROWS = 5;
export const MIN_COLUMNS = 30;

export function hasRoom({ rows = 24, columns = 80 }: TerminalSize): boolean {
	return rows >= MIN_ROWS && columns >= MIN_COLUMNS;
}

/** @param env - `CI` and `TERM` count, only for "auto" */
export function isLive(view: ReporterView, terminal: TerminalSize, env: NodeJS.ProcessEnv): boolean {
	if (view === "plain" || !terminal.isTTY) return false;
	if (view === "live") return true;
	const isCI = Boolean(env.CI) && env.CI !== "false";
	return !isCI && env.TERM !== "dumb" && hasRoom(terminal);
}

/** Reporters of Vitest that write to the terminal during a run */
const TERMINAL_REPORTERS = ["default", "verbose", "dot", "tree", "minimal", "agent", "tap", "tap-flat"];

/** Name of the first reporter that writes to the terminal too */
export function secondReporter(reporters: ReadonlyArray<object | string>): string | undefined {
	const names = reporters.map((one) => (Array.isArray(one) ? one[0] : one));
	return TERMINAL_REPORTERS.find((name) => names.includes(name));
}
