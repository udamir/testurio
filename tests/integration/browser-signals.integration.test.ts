/**
 * T-23: no browser stays, whatever ends the run. Except for two cases of `vitest run`, which the docs name: with
 * threads, and when Vitest kills its process so early that the browser forgets that it was asked to close.
 */

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { browsersBelow, isAlive } from "../helpers/browser-processes";
import { newBrowser } from "../helpers/browser-site";
import { runCase } from "../helpers/run-case";
import {
	COMMAND_ENV,
	checkBuilt,
	cleanEnv,
	commandArguments,
	FIXTURES,
	readRecords,
	TEMP,
	vitestArguments,
} from "../helpers/run-vitest";

const FILE = "browser/hang.test.ts";
const CONFIG = ["--config", path.join(FIXTURES, "browser/pool.config.ts")];
const TRACER = path.join(FIXTURES, "browser/signal-trace.cjs");
/** `canStay`: the browser may stay. The Chrome of macOS does, the headless shell of Chromium on Linux ends by itself */
const RUNS = [
	{ name: "testurio run", pool: "forks", canStay: false, after: true },
	{ name: "testurio run", pool: "threads", canStay: false, after: true },
	{ name: "vitest run", pool: "forks", canStay: false, after: false },
	{ name: "vitest run", pool: "threads", canStay: true, after: false },
];

interface TraceLine {
	role: "main" | "forks" | "watchdog";
	pid: number;
	what: string;
}

function readTrace(file: string): TraceLine[] {
	if (!existsSync(file)) return [];
	const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
	rmSync(file);
	return lines.map((line) => JSON.parse(line));
}

/**
 * Ctrl+C ends the main process of Vitest at once, and its watchdog then kills the process with the tests. Everything
 * else must have been right until then, so that no fault of testurio is excused: Playwright listened, and when it still
 * got the signal, it has asked the browser to close.
 */
function wasKilledTooEarly(trace: readonly TraceLine[]): boolean {
	const worker = trace.find(({ role }) => role === "forks")?.pid;
	const seen = trace.filter(({ pid }) => pid === worker).map(({ what }) => what);
	return (
		trace.some(({ role, what }) => role === "watchdog" && what === `SIGKILL to ${worker}`) &&
		seen.includes("Playwright listens") &&
		!seen.includes("Playwright listens no longer") &&
		!seen.includes("killed the browser") &&
		!seen.includes("could not kill the browser") &&
		(!seen.includes("SIGINT") || seen.includes("asked the browser to close"))
	);
}

it.skipIf(process.platform === "win32").each(RUNS)(
	"T-23: Ctrl+C in $name with $pool",
	{ timeout: 180_000 },
	async (run) => {
		const canBeKilled = run.name === "vitest run" && run.pool === "forks";
		// Under a load of 21 to 56 that happened in 8 of 200 runs
		await repeatWhenKilled(canBeKilled, () => pressCtrlC(run, canBeKilled));
	}
);

/** @param run - false when Vitest has killed the process too early. A browser that never closes is a fault all the same */
async function repeatWhenKilled(canBeKilled: boolean, run: () => Promise<boolean>): Promise<void> {
	for (let left = canBeKilled ? 4 : 1; ; left--) {
		if (await run()) return;
		expect(left, "a browser stayed in every run").toBeGreaterThan(1);
	}
}

/** @returns false when the browser stays because Vitest has killed its process too early */
async function pressCtrlC({ name, pool, canStay, after }: (typeof RUNS)[number], isTraced: boolean): Promise<boolean> {
	checkBuilt(["core", "vitest", "browser"]);
	mkdirSync(TEMP, { recursive: true });
	const recordFile = path.join(TEMP, `${randomUUID()}.jsonl`);
	const traceFile = path.join(TEMP, `${randomUUID()}.trace.jsonl`);
	const args = name === "vitest run" ? vitestArguments(["run", FILE, ...CONFIG]) : commandArguments([FILE], CONFIG);
	const env = {
		...cleanEnv(),
		...COMMAND_ENV,
		PLAYWRIGHT_CHROMIUM: process.env.PLAYWRIGHT_CHROMIUM,
		POOL: pool,
		RECORD: recordFile,
		...(isTraced && { NODE_OPTIONS: `--require "${TRACER}"`, TRACE: traceFile }),
	};
	// In a group of its own, so that all of it gets the signal, as from a terminal
	const child = spawn(process.execPath, args, { cwd: FIXTURES, env, detached: true, stdio: "ignore" });
	const { pid = 0 } = child;
	const closed = new Promise((resolve) => child.once("close", resolve));
	let browsers: number[] = [];
	try {
		await vi.waitFor(() => expect(readRecords(recordFile, { keep: true })).toHaveLength(1), 30_000);
		browsers = browsersBelow(pid);
		expect(browsers.length).toBeGreaterThan(0);
		process.kill(-pid, "SIGINT");
		await Promise.race([closed, delay(15_000, undefined, { ref: false })]);
		expect(isAlive(pid)).toBe(false);
		if (!canStay) {
			const areGone = () => expect(browsers.filter(isAlive)).toEqual([]);
			await vi.waitFor(areGone, 30_000).catch(() => undefined);
			const trace = readTrace(traceFile);
			if (browsers.some(isAlive) && wasKilledTooEarly(trace)) return false;
			expect(browsers.filter(isAlive), JSON.stringify(trace, null, 1)).toEqual([]);
		}
		const events = readRecords(recordFile).map(({ event }) => event);
		expect(events).toEqual(after ? ["hangs", "after x"] : ["hangs"]);
		return true;
	} finally {
		if (isAlive(pid)) process.kill(-pid, "SIGKILL");
		for (const browser of browsers.filter(isAlive)) process.kill(browser, "SIGKILL");
		for (const file of [recordFile, traceFile]) rmSync(file, { force: true });
	}
}

/**
 * Playwright kills a browser that does not react after 30 s, or when its process ends. The first needs a process that
 * lives on, the second one that Playwright hears the end of: only `vitest run` with forks.
 */
const STOPS = RUNS.flatMap(({ name, pool }) =>
	[false, true].map((cancel) => ({ name, pool, cancel, stays: name === "testurio run" || pool === "threads" }))
);

it.skipIf(process.platform === "win32").each(STOPS)(
	"T-35: a browser that does not close, in $name with $pool, with Ctrl+C at the stop: $cancel",
	{ timeout: 180_000 },
	async (run) => {
		const canBeKilled = run.cancel && run.name === "vitest run" && run.pool === "forks";
		// Seen once in 940 runs, and in each run whose process is busy for 0.5 s when Ctrl+C comes
		await repeatWhenKilled(canBeKilled, () => stopFrozen(run, canBeKilled));
	}
);

/** @returns false when the browser stays because Vitest has killed its process too early */
async function stopFrozen({ name, pool, cancel, stays }: (typeof STOPS)[number], isTraced: boolean): Promise<boolean> {
	checkBuilt(["core", "vitest", "browser"]);
	mkdirSync(TEMP, { recursive: true });
	const recordFile = path.join(TEMP, `${randomUUID()}.jsonl`);
	const traceFile = path.join(TEMP, `${randomUUID()}.trace.jsonl`);
	const file = "browser/frozen.test.ts";
	const args = name === "vitest run" ? vitestArguments(["run", file, ...CONFIG]) : commandArguments([file], CONFIG);
	const env = {
		...cleanEnv(),
		...COMMAND_ENV,
		PLAYWRIGHT_CHROMIUM: process.env.PLAYWRIGHT_CHROMIUM,
		POOL: pool,
		RECORD: recordFile,
		...(isTraced && { NODE_OPTIONS: `--require "${TRACER}"`, TRACE: traceFile }),
	};
	const child = spawn(process.execPath, args, { cwd: FIXTURES, env, detached: true, stdio: "ignore" });
	const { pid = 0 } = child;
	const closed = new Promise((resolve) => child.once("close", resolve));
	const events = () => readRecords(recordFile, { keep: true }).map(({ event }) => event);
	let frozen: number[] = [];
	try {
		await vi.waitFor(() => expect(events()).toHaveLength(1), 30_000);
		frozen = events().map((event) => Number(event.replace("frozen ", "")));
		expect(frozen.map(isAlive)).toEqual([true]);
		if (cancel) process.kill(-pid, "SIGINT");
		expect(await Promise.race([closed, delay(20_000, "still runs", { ref: false })])).toBe(cancel ? 130 : 0);
		if (stays) {
			expect(frozen.map(isAlive)).toEqual([true]);
			// It was asked to close, and does so as soon as it can
			process.kill(frozen[0], "SIGCONT");
		}
		// Beside many other browsers this took up to 16 s
		const areGone = () => expect(frozen.map(isAlive)).toEqual([false]);
		await vi.waitFor(areGone, 30_000).catch(() => undefined);
		const trace = readTrace(traceFile);
		if (isTraced && frozen.some(isAlive) && wasKilledTooEarly(trace)) return false;
		expect(frozen.map(isAlive), JSON.stringify(trace, null, 1)).toEqual([false]);
		return true;
	} finally {
		if (isAlive(pid)) process.kill(-pid, "SIGKILL");
		for (const browser of frozen.filter(isAlive)) process.kill(browser, "SIGKILL");
		for (const one of [recordFile, traceFile]) rmSync(one, { force: true });
	}
}

it("T-23: a failed start of another component, and a failed step", async () => {
	const known = browsersBelow();
	const browser = newBrowser(() => ({ port: 1 }), { timeout: 200 });
	const failing = newBrowser(() => ({ port: 1 }), {}, "failing");
	failing.start = async () => {
		await vi.waitFor(() => expect(browser.isStarted()).toBe(true), 5000);
		throw new Error("no start");
	};
	const start = await runCase([browser, failing], () => {});
	expect(start.error).toContain("no start");
	const step = await runCase([browser], (t) => {
		t.use(browser).run("fails", () => {
			throw new Error("no step");
		});
	});
	expect(step.error).toContain("no step");
	await vi.waitFor(() => expect(browsersBelow().filter((pid) => !known.includes(pid))).toEqual([]), 5000);
});
