/**
 * Runs files of tests/fixtures/vitest in a Vitest with a terminal of its own, and reads its screen.
 */

import { setTimeout as pause } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import { spawn } from "@lydell/node-pty";
import xterm from "@xterm/headless";
import { COMMAND_ENV, COVERAGE, cleanEnv, commandArguments, FIXTURES, vitestArguments } from "./run-vitest";

export interface TerminalOptions {
	rows?: number;
	columns?: number;
	env?: Record<string, string | undefined>;
	/** Default: vitest.config.ts of the fixtures */
	config?: string;
	/** Default: the one of testurio. An empty list: those of the config */
	reporters?: string[];
	watch?: boolean;
	/** `testurio run`, which has its own reporter. Options of Vitest stand in `args` behind `--` */
	command?: boolean;
}

/** Everything that was written until a moment, as a user sees it */
export interface Snapshot {
	/** Ends of the lines without spaces. A line that is wider than the window is several lines */
	screen: string[];
	time: number;
}

/** A run may take longer on a loaded computer than the test that waits for it */
const LIMIT = 50_000;

export class TerminalRun {
	readonly screens: Snapshot[] = [];
	/** All bytes, with the codes for the terminal */
	output = "";
	exitCode?: number;
	private readonly terminal;
	private readonly process;
	private readonly ended;
	private writing: Promise<void> = Promise.resolve();

	constructor(args: string[], options: TerminalOptions = {}) {
		const { rows = 24, columns = 80, env, watch, command } = options;
		const { config = "vitest.config.ts", reporters = command ? [] : ["@testurio/vitest/reporter"] } = options;
		const own = reporters.map((name) => `--reporter=${name}`);
		this.terminal = new xterm.Terminal({ rows, cols: columns, scrollback: 100_000, allowProposedApi: true });
		const node = command
			? commandArguments([...own, ...(watch ? ["--watch"] : []), ...args], ["--config", config])
			: vitestArguments([watch ? "watch" : "run", ...args, ...own, "--config", config]);
		this.process = spawn(process.execPath, node, {
			name: "xterm-256color",
			rows,
			cols: columns,
			cwd: FIXTURES,
			env: definedOnly({
				...cleanEnv(),
				...COVERAGE,
				...(command && COMMAND_ENV),
				...{ NO_COLOR: undefined, FORCE_COLOR: undefined },
				...env,
			}),
		});
		this.process.onData((data) => {
			this.output += data;
			this.writing = new Promise((resolve) => {
				this.terminal.write(data, () => {
					this.screens.push({ screen: this.screen(), time: Date.now() });
					resolve();
				});
			});
		});
		this.ended = new Promise<void>((resolve) => {
			this.process.onExit(({ exitCode }) => {
				this.exitCode = exitCode;
				resolve();
			});
		});
	}

	get pid(): number {
		return this.process.pid;
	}

	/** What the window shows now */
	screen(): string[] {
		return this.lines(this.terminal.buffer.active.baseY);
	}

	/** With all that has left the window at its top */
	lines(from = 0): string[] {
		const { active } = this.terminal.buffer;
		const line = (index: number) => active.getLine(from + index)?.translateToString(true) ?? "";
		return Array.from({ length: active.length - from }, (_, index) => line(index));
	}

	/** As one text, where a line that was too wide for the window is one line again */
	text(): string {
		const { active } = this.terminal.buffer;
		let text = "";
		for (let index = 0; index < active.length; index++) {
			const line = active.getLine(index);
			if (!line) continue;
			const isCut = active.getLine(index + 1)?.isWrapped === true;
			text += line.translateToString(!isCut) + (isCut ? "" : "\n");
		}
		// Paths of Windows
		return text.trimEnd().replaceAll("live\\", "live/");
	}

	get isCursorVisible(): boolean {
		return this.output.lastIndexOf("\u001b[?25h") >= this.output.lastIndexOf("\u001b[?25l");
	}

	/** The first screen since `from` for which it is true, also one that has been there before */
	async until(what: string, isTrue: (screen: string) => boolean, from = 0): Promise<string[]> {
		const end = Date.now() + LIMIT;
		for (let seen = 0; ; ) {
			for (; seen < this.screens.length; seen++) {
				const { screen, time } = this.screens[seen];
				if (time >= from && isTrue(screen.join("\n"))) return screen;
			}
			if (this.exitCode !== undefined || Date.now() > end) {
				throw new Error(`No screen with ${what}, exit code ${this.exitCode}:\n${this.lines().join("\n")}`);
			}
			await pause(20);
		}
	}

	type(keys: string): void {
		this.process.write(keys);
	}

	resize(columns: number, rows: number): void {
		// First the window, as in a real terminal
		this.terminal.resize(columns, rows);
		this.process.resize(columns, rows);
	}

	/** Waits for the end of the process */
	async end(): Promise<this> {
		const limit = setTimeout(() => this.kill(), LIMIT);
		await this.ended;
		clearTimeout(limit);
		// The last bytes may arrive after the end
		await pause(100);
		await this.writing;
		return this;
	}

	kill(): void {
		if (this.exitCode === undefined) this.process.kill();
	}
}

/** `node-pty` makes the text "undefined" of a variable without a value */
function definedOnly(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	return Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined));
}

/** Without colours */
export const plain = stripVTControlCharacters;
