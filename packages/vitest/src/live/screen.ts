/**
 * The live part at the end of the terminal. `log-update` draws it.
 */

import { clearScreenDown, cursorTo, moveCursor } from "node:readline";
import { styleText } from "node:util";
import cliTruncate from "cli-truncate";
import { createLogUpdate } from "log-update";
import { oneLine } from "../one-line";
import type { RenderOptions } from "./render";
import type { Output } from "./streams";
import { MIN_ROWS } from "./view";

/** Time between two drawings (ms) */
const INTERVAL = 100;

export interface ScreenOptions {
	output: Output;
	render: (options: RenderOptions) => string[];
	/** Called once. Then only `stop()` is left to call */
	onError: (error: unknown) => void;
}

export class LiveScreen {
	// Vitest hides the cursor in a terminal and shows it at the end, also after a signal
	private readonly update;
	private readonly color: boolean;
	private readonly timer: NodeJS.Timeout;
	private frame = 0;
	/** Empty: there is no live part on the screen */
	private lines: string[] = [];
	/** Width of the window when they were drawn */
	private columns = 0;

	constructor(private readonly options: ScreenOptions) {
		const { output } = options;
		this.update = createLogUpdate(output.canvas, { showCursor: true });
		this.color = styleText("red", "x", { stream: output.terminal }) !== "x";
		this.timer = setInterval(() => {
			try {
				this.draw();
			} catch (error) {
				options.onError(error);
			}
		}, INTERVAL).unref();
		output.collect();
	}

	/** Takes the live part away for good, and writes all that waits */
	stop(): void {
		clearInterval(this.timer);
		try {
			this.clear();
		} finally {
			this.options.output.end();
		}
	}

	private draw(): void {
		const { output, render } = this.options;
		const { rows, columns } = output.canvas;
		// The lines may wrap in a window that got narrower. `log-update` does not know it
		if (output.hasLines || columns < this.columns) this.clear();
		output.flush();
		const open = rows > MIN_ROWS ? openLine(output.openText, columns) : [];
		const lines = render({
			rows: rows - open.length,
			columns,
			now: Date.now(),
			frame: this.frame++,
			color: this.color,
		});
		const part = [...open, ...(lines.length > 0 ? ["", ...lines] : [])];
		if (part.length === 0) {
			this.clear();
			return;
		}
		output.endLine();
		this.lines = part;
		this.columns = columns;
		this.update(part.join("\n"));
	}

	private clear(): void {
		const { canvas } = this.options.output;
		const { columns } = canvas;
		const lines = this.lines.splice(0);
		if (lines.length === 0) return;
		// Keys that the user has pressed may have moved it
		cursorTo(canvas, 0);
		moveCursor(canvas, 0, -lines.reduce((sum, line) => sum + rowsOf(line, columns), 0));
		clearScreenDown(canvas);
		this.update.done();
	}
}

/** What a terminal shows of a text without a line end: a progress starts its line again and again */
function openLine(text: string, columns: number): string[] {
	const line = oneLine(text.split("\r").findLast(Boolean) ?? "");
	return line ? [cliTruncate(line, columns - 1)] : [];
}

/** Lines of the window that a text takes. `cli-truncate` leaves a text alone that fits into a width */
function rowsOf(line: string, columns: number): number {
	let rows = 1;
	while (cliTruncate(line, rows * columns) !== line) rows++;
	return rows;
}
