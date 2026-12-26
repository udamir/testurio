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

/** For the drawing. Some terminals tell 0, or no number at all */
export function sizeOf({ rows, columns }: TerminalSize): { rows: number; columns: number } {
	return { rows: rows || 24, columns: columns || 80 };
}

/** @param env - `CI` and `TERM` count, only for "auto" */
export function isLive(view: ReporterView, terminal: TerminalSize, env: NodeJS.ProcessEnv): boolean {
	if (view === "plain" || !terminal.isTTY) return false;
	if (view === "live") return true;
	const isCI = Boolean(env.CI) && env.CI !== "false";
	return !isCI && env.TERM !== "dumb" && hasRoom(terminal);
}
