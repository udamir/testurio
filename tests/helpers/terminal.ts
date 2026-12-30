/**
 * Runs a command in a real terminal: what is typed there arrives as in the terminal of a user.
 */

import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import { type IPty, spawn } from "@lydell/node-pty";
import { onTestFinished } from "vitest";
import { COMMAND_ENV, cleanEnv, commandArguments, FIXTURES, readRecords, TEMP } from "./run-vitest";

export const CTRL_C = "\x03";

/** `exitCode` after SIGABRT */
const ABORTED = 1006;

/** The longest wait for one thing (ms) */
const LIMIT = 40_000;

export class Terminal {
	exitCode?: number;
	private raw = "";
	private readonly pty: IPty;
	private readonly records = path.join(TEMP, `${randomUUID()}.jsonl`);

	/** @param args - For Node */
	constructor(args: string[], env: Record<string, string | undefined> = {}, cwd = FIXTURES) {
		mkdirSync(TEMP, { recursive: true });
		this.pty = spawn(process.execPath, args, {
			cwd,
			// Wide enough, so that no line of a test is broken
			cols: 200,
			rows: 50,
			env: { ...cleanEnv(), NO_COLOR: "1", FORCE_COLOR: undefined, RECORD: this.records, RUST_BACKTRACE: "1", ...env },
		});
		this.pty.onData((text) => {
			this.raw += text;
		});
		this.pty.onExit(({ exitCode, signal }) => {
			this.exitCode = signal ? 1000 + signal : exitCode;
		});
		onTestFinished(() => {
			if (this.exitCode === undefined) this.pty.kill(process.platform === "win32" ? undefined : "SIGKILL");
			rmSync(this.records, { force: true });
			// Seen a few times, and the reason is not known: Node or a native module says it here
			if (this.exitCode === ABORTED) console.error(`The command was aborted (SIGABRT):\n${this.output}`);
		});
	}

	/** Without the control characters */
	get output(): string {
		return stripVTControlCharacters(this.raw).replaceAll("\r", "");
	}

	get pid(): number {
		return this.pty.pid;
	}

	/** What the fixtures have recorded until now */
	get events(): string[] {
		return this.read().map(({ event }) => event);
	}

	/** Of the processes with tests */
	get pids(): number[] {
		return [...new Set(this.read().map(({ pid }) => pid))];
	}

	press(keys: string): void {
		this.pty.write(keys);
	}

	async until(what: string, isTrue: () => boolean, limit = LIMIT): Promise<void> {
		for (const start = Date.now(); !isTrue(); await delay(20)) {
			const isOver = this.exitCode !== undefined || Date.now() - start > limit;
			if (isOver && !isTrue()) {
				const state = this.exitCode === undefined ? "still runs" : `ended with ${this.exitCode}`;
				throw new Error(`Waiting for ${what}. The command ${state}.\n${this.events.join("\n")}\n${this.output}`);
			}
		}
	}

	untilEvent(event: string, count = 1): Promise<void> {
		return this.until(`${count} x "${event}"`, () => this.events.filter((one) => one === event).length >= count);
	}

	untilText(text: string, count = 1, limit = LIMIT): Promise<void> {
		return this.until(`${count} x "${text}"`, () => this.output.split(text).length > count, limit);
	}

	/** @returns The exit code. 1000 and more: a signal has ended the process */
	async ended(): Promise<number | undefined> {
		await this.until("the end", () => this.exitCode !== undefined);
		return this.exitCode;
	}

	private read(): ReturnType<typeof readRecords> {
		return readRecords(this.records, { keep: true });
	}
}

/** `testurio run` with files of tests/fixtures/vitest */
export function openRun(args: string[], env: Record<string, string | undefined> = {}, cwd?: string): Terminal {
	return new Terminal(commandArguments(args), { ...COMMAND_ENV, ...env }, cwd);
}

export function isAlive(pid: number): boolean {
	try {
		return process.kill(pid, 0);
	} catch {
		return false;
	}
}
