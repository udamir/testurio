/**
 * The live part at the end of the terminal. `log-update` draws it.
 */

import { clearScreenDown, moveCursor } from "node:readline";
import { styleText } from "node:util";
import cliTruncate from "cli-truncate";
import { createLogUpdate } from "log-update";
import type { RenderOptions } from "./render";
import type { LastText, Terminal } from "./streams";

/** Time between two drawings (ms) */
const INTERVAL = 100;

export interface ScreenOptions {
	terminal: Terminal;
	lastText: LastText;
	render: (options: RenderOptions) => string[];
	/** Called once. The live part is gone then */
	onError: (error: unknown) => void;
}

export class LiveScreen {
	// Vitest hides the cursor in a terminal and shows it at the end, also after a signal
	private readonly update;
	private readonly color: boolean;
	private timer?: NodeJS.Timeout;
	private frame = 0;
	/** Empty: there is no live part on the screen */
	private lines: string[] = [];
	/** Width of the window when they were drawn */
	private columns = 0;
	private depth = 0;

	constructor(private readonly options: ScreenOptions) {
		const { terminal } = options;
		this.update = createLogUpdate(terminal, { showCursor: true });
		this.color = styleText("red", "x", { stream: terminal }) !== "x";
		this.timer = setInterval(() => {
			this.frame++;
			this.guard(() => this.draw());
		}, INTERVAL).unref();
	}

	/**
	 * Everything that is printed during the call stays, above the live part.
	 *
	 * @param endsLine - Whether the text has a line end. Without one more of it may come: the live part waits
	 */
	above<T>(print: () => T, endsLine?: boolean): T {
		if (this.depth++ === 0) this.guard(() => this.clear());
		try {
			return this.options.lastText.around(print, endsLine);
		} finally {
			if (--this.depth === 0 && !this.options.lastText.isOpen) this.guard(() => this.draw());
		}
	}

	/** Takes the live part away for good */
	stop(): void {
		clearInterval(this.timer);
		this.timer = undefined;
		this.clear();
	}

	private guard(call: () => void): void {
		if (!this.timer) return;
		try {
			call();
		} catch (error) {
			clearInterval(this.timer);
			this.timer = undefined;
			this.options.onError(error);
		}
	}

	private draw(): void {
		const { terminal, lastText, render } = this.options;
		const { rows = 24, columns = 80 } = terminal;
		const lines = render({ rows, columns, now: Date.now(), frame: this.frame, color: this.color });
		if (lines.length === 0 || columns < this.columns || lastText.checkOthers()) this.clear();
		if (lines.length === 0) return;
		this.lines = ["", ...lines];
		this.columns = columns;
		lastText.around(() => {
			// The live part starts on a line of its own, because the whole line is erased with it
			if (lastText.isOpen) terminal.write("\n");
			this.update(this.lines.join("\n"));
		}, true);
	}

	private clear(): void {
		const { terminal, lastText } = this.options;
		const { columns = 80 } = terminal;
		const lines = this.lines.splice(0);
		if (lines.length === 0) return;
		// An open text stands where the live part ended: better an old copy of it than a lost text
		const hasOpenText = lastText.checkOthers() || lastText.isOpen;
		lastText.around(() => {
			if (!hasOpenText && columns >= this.columns) {
				this.update.clear();
				return;
			}
			// `log-update` does not know that the terminal has made several lines of one when the window got narrower
			if (!hasOpenText) {
				moveCursor(terminal, 0, -lines.reduce((sum, line) => sum + rowsOf(line, columns), 0));
				clearScreenDown(terminal);
			}
			this.update.done();
		});
	}
}

/** Lines of the window that a text takes. `cli-truncate` leaves a text alone that fits into a width */
function rowsOf(line: string, columns: number): number {
	let rows = 1;
	while (cliTruncate(line, rows * columns) !== line) rows++;
	return rows;
}
