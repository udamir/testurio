/**
 * `testurio run --watch` in a real terminal: every run starts and stops everything once.
 */

import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { FIXTURES, TEMP } from "../helpers/run-vitest";
import { CTRL_C, isAlive, openRun } from "../helpers/terminal";

/** A copy that the test may change */
function copyFiles(): string {
	const folder = path.join(TEMP, `watch-${randomUUID()}`);
	mkdirSync(folder, { recursive: true });
	const above = path.relative(folder, FIXTURES).replaceAll("\\", "/");
	for (const file of readdirSync(path.join(FIXTURES, "watch"))) {
		const code = readFileSync(path.join(FIXTURES, "watch", file), "utf8");
		writeFileSync(path.join(folder, file), code.replaceAll('"../', `"${above}/`));
	}
	onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
	return folder;
}

it("T-72, T-99: changed files, a key, a changed config, Ctrl+C", { timeout: 120_000 }, async () => {
	const folder = copyFiles();
	const change = (file: string, text: string) => writeFileSync(path.join(folder, file), text);
	const terminal = openRun(["--watch"], {}, folder);
	const waiting = "press q to quit";
	/** Of the last run */
	let seen = 0;
	const nextEvents = () => {
		const events = terminal.events.slice(seen);
		seen += events.length;
		return events.filter((event) => !/^(begin|end) /.test(event));
	};
	/** The kept component stops after the run, when the process ends */
	const untilRuns = async (count: number) => {
		await terminal.untilEvent("stop kept", count);
		await terminal.untilText(waiting, count);
	};

	await untilRuns(1);
	expect(nextEvents()).toEqual(["handlers 1", "start kept", "a 1", "b 1", "stop kept"]);

	// A single file needs no shared process
	change("a.ts", 'export const text = "a 2";\n');
	await untilRuns(2);
	expect(nextEvents()).toEqual(["start kept", "a 2", "stop kept"]);

	change("a.ts", 'export const text = "failing a 3";\n');
	await untilRuns(3);
	expect(nextEvents()).toEqual(["start kept", "failing a 3", "stop kept"]);

	// Only the failed files
	terminal.press("f");
	await untilRuns(4);
	expect(nextEvents()).toEqual(["start kept", "failing a 3", "stop kept"]);

	terminal.press("a");
	await untilRuns(5);
	expect(nextEvents()).toEqual(["start kept", "failing a 3", "b 1", "stop kept"]);

	change("a.ts", 'export const text = "a 4";\n');
	await untilRuns(6);
	nextEvents();
	change("vitest.config.ts", `${readFileSync(path.join(folder, "vitest.config.ts"), "utf8")}\n`);
	await untilRuns(7);
	// Only the handler of the command, also after the restart of Vitest
	const [handlers, start, ...rest] = nextEvents();
	expect([handlers, start, rest.pop()]).toEqual(["handlers 1", "start kept", "stop kept"]);
	// Vitest starts with the file that took longer the last time
	expect(rest.sort()).toEqual(["a 4", "b 1"]);

	terminal.press(CTRL_C);
	expect(await terminal.ended()).toBe(130);
	await expect.poll(() => terminal.pids.filter(isAlive)).toEqual([]);
	expect(terminal.output).not.toMatch(/MaxListeners|Unhandled/);
});

it("T-69, T-72: a filter without a match is no error in watch mode", { timeout: 60_000 }, async () => {
	const terminal = openRun(["basic", "-t", "nobody", "--watch", "--", "--config", "live/watch.config.ts"]);
	await terminal.untilText("press q to quit");
	terminal.press("q");
	expect(await terminal.ended()).toBe(0);
	expect(terminal.output).not.toContain("No test matches");
});
