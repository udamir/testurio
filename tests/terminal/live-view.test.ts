/**
 * The live view in a terminal: real runs of Vitest, and what the window shows meanwhile.
 */

import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { configFile, newFolder, projectConfig } from "../helpers/command-files";
import { TerminalRun } from "../helpers/run-in-terminal";
import { readRecords, runVitest, TEMP } from "../helpers/run-vitest";

const RUNNING = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/;
const ESC = "\u001b";
/** Codes that move the cursor or erase */
const MOVES = new RegExp(`${ESC}\\[\\d*[A-HJK]`);
const COLORS = new RegExp(`${ESC}\\[[\\d;]*m`);

/**
 * On Windows the terminal between the process and the window writes the codes itself: it draws the window anew, also
 * after each change of the size. So only tests that read the text of the window run there, not those that compare
 * bytes, colours, each drawing or what has left the window at its top.
 */
const isWindows = process.platform === "win32";
const itOnUnix = it.runIf(!isWindows);

const runs: TerminalRun[] = [];

function start(...run: ConstructorParameters<typeof TerminalRun>): TerminalRun {
	const terminal = new TerminalRun(...run);
	runs.push(terminal);
	return terminal;
}

/** As in the terminal, without what differs between two runs */
function withoutTimes(text: string): string {
	return text
		.replaceAll(/\b[\d.]+m?s\b/g, "<time>")
		.replaceAll(/<time> \((?:\w+ \d+%(?:, )?)+\)$/gm, "<time>")
		.replaceAll(/\d\d:\d\d:\d\d/g, "<now>");
}

/** The lines below the last empty one: the live part, when there is one */
function lastPart(screen: string[]): string[] {
	const lines = screen.join("\n").trimEnd().split("\n");
	return lines.slice(lines.lastIndexOf("") + 1);
}

const count = (text: string, part: string) => text.split(part).length - 1;

/** The live part is there to its last line: the bytes of one drawing may arrive in pieces */
const isWhole = (screen: string) => / done(, \d+ failed)?$/.test(screen.trimEnd());

/** The terminal is as before */
function expectClean(run: TerminalRun, exitCode: number): void {
	const text = run.text();
	expect(text).not.toMatch(RUNNING);
	expect(text).not.toMatch(/^ {5}→/m);
	expect(run.isCursorVisible).toBe(true);
	expect(run.exitCode, text).toBe(exitCode);
}

describe("live view in a terminal", { timeout: 60_000 }, () => {
	afterEach(() => {
		for (const run of runs.splice(0)) run.kill();
	});

	it("T-110, T-126: a slow test case with its steps, one line at the end", async () => {
		const run = start(["live/slow"]);
		const lines = lastPart(
			await run.until("half a second", (screen) => /Pay an order {2}0\.[5-9]s/.test(screen) && isWhole(screen))
		);
		expect(lines).toEqual([
			expect.stringMatching(/^ [⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] Orders > Pay an order {2}0\.\ds$/),
			expect.stringMatching(/^ {5}✓ 1 Request work {2}\d+ms$/),
			expect.stringMatching(/^ {5}✓ 2 Handle request work {2}\d+ms$/),
			expect.stringMatching(/^ {5}→ 3 Handle response for work {2}0\.\ds$/),
			" 1 of 2 done",
		]);
		await run.until("a second", (screen) => /Pay an order {2}1\.\ds/.test(screen));

		await run.end();
		expectClean(run, 0);
		expect(run.text()).toMatch(/\n {3}Duration .*$/);
		expect(run.text()).toMatch(
			/vitest\n\n ✓ \S+ > Orders > Find an order \d+ms\n ✓ \S+ > Orders > Pay an order \d+ms\n\n Test Files/
		);
	});

	it("T-111, T-126: test cases at the same time in two files, 14 x 70", async () => {
		const run = start(["live/parallel"], { rows: 14, columns: 70 });
		const screen = await run.until("two entries", (text) => count(text, "→ 3") === 2 && text.includes("+3 more"));
		const lines = lastPart(screen);
		expect(lines.length).toBeLessThanOrEqual(12);
		expect(lines.filter((line) => RUNNING.test(line))).toHaveLength(2);
		// The steps of a test case have its name as their label
		for (const index of [0, 4]) expect(lines[index + 1]).toMatch(/^ {5}✓ 1 Request work/);

		await run.end();
		expectClean(run, 0);
		for (const name of ["Create an order", "Pay an order", "Cancel an order", "Log in", "Log out"])
			expect(count(run.text(), `> ${name} `), name).toBe(1);
	});

	itOnUnix("T-104: names that are long, wide, or have codes and secrets", async () => {
		const run = start(["live/names"], { rows: 24, columns: 45, env: { PAUSE: "600" } });
		const lines = lastPart(await run.until("all names", (screen) => count(screen, "→ 3") === 4 && isWhole(screen)));
		// One line of the window for each, with its time
		expect(lines.pop()).toBe(" 0 of 4 done");
		expect(lines).toHaveLength(16);
		for (const line of lines) expect(line).toMatch(/ {2}[\d.]+m?s$/);
		expect(lines.join("\n")).toContain("password=***");

		await run.end();
		expectClean(run, 0);
	});

	it("T-112, T-126: every way in which a test case can end", async () => {
		const run = start(["live/states", "--retry=1"], { rows: 50, env: { FORCE_COLOR: "1" } });
		const retry = lastPart(
			await run.until("a retry", (screen) => /Second try \(retry x1\) .*\n.*1 Request/.test(screen))
		);
		expect(retry[0]).toMatch(/^ \S Retry > Second try \(retry x1\) {2}/);
		expect(
			lastPart(
				await run.until(
					"a test without steps",
					(screen) => /\S Ordinary > without steps/.test(screen) && isWhole(screen)
				)
			)
		).toEqual([expect.stringMatching(/^ \S Ordinary > without steps {2}/), " 7 of 8 done, 3 failed"]);

		await run.end();
		expectClean(run, 1);
		const text = withoutTimes(run.text());
		expect(text).toContain(" ✓ live/states.test.ts > Orders > Pay an order <time>\n");
		expect(text).toMatch(
			/ × live\/states\.test\.ts > Orders > Check an order <time> \(retry x1\)\n( {3}→ Assertion "check is done" failed: the predicate returned false\n){2} {5}✓ 1 Request work\n/
		);
		// T-129: in the colour of Vitest, with the whole text at the end
		// The terminal of Windows writes the codes of colours in its own way
		if (process.platform !== "win32") {
			expect(run.output).toContain(
				'\u001b[31m   → Assertion "check is done" failed: the predicate returned false\u001b[39m'
			);
		}
		expect(text.split("Failed Tests")[1]).toMatch(
			/Assertion failed: check is done\n[\s\S]*?At: test case "Check an order"/
		);
		expect(text).toMatch(/\n {5}✗ 3 Handle response for work\n {5}↓ 4 Request work\n/);
		expect(text).toMatch(/\n {5}! 3 Handle response for work\n/);
		expect(text).toMatch(/↓ \S+ > Orders > Checkout > Buy (<time> )?\["Log in" failed\]\n/);
		expect(text).toContain("✓ live/states.test.ts > Retry > Second try <time> (retry x1)");
		// T-130
		expect(text).toMatch(/\n {5}↳ Server "orders server": .* was never called\.\n {9}\S/);
		expect(text).toMatch(/Warnings {2}1$/m);
		// Neither the file, which is loaded, nor a hook of the user
		const running = run.screens
			.filter(({ screen }) => screen.join("\n").includes("✓ live"))
			.map(({ screen }) => screen);
		expect(running.length).toBeGreaterThan(10);
		expect(running.flat().filter((line) => /^ \S (live\Wstates.test.ts$|Ordinary {2}st)/.test(line))).toEqual([]);
	});

	/** Of all pictures: the numbers of the last line of the live part */
	function progressOf(run: TerminalRun): number[][] {
		return run.screens.flatMap(({ screen }) => {
			const [, ...numbers] = / (\d+) of (\d+) done(?:, (\d+) failed)?$/.exec(lastPart(screen).at(-1) ?? "") ?? [];
			return numbers.length > 0 ? [numbers.map((text) => Number(text ?? 0))] : [];
		});
	}

	itOnUnix.each<[string, string[], number[]]>([
		["tries, `skip`, a flow, ordinary tests", ["live/states", "--retry=1"], [8, 8, 3]],
		["a filter", ["live/states", "live/slow", "-t", "Checkout|Find"], [3, 3, 1]],
		["files one after another", ["live/slow", "live/parallel-2", "--no-file-parallelism"], [4, 4, 0]],
		["a file that does not load", ["live/slow", "misuse/no-list", "--no-file-parallelism"], [2, 2, 0]],
		["`bail`: the others do not run", ["live/states", "--bail=1"], [2, 8, 1]],
	])("T-127: how many are done: %s", async (_, args, last) => {
		const reporters = ["./live/late-end-reporter.ts"];
		const run = await start(args, { reporters, env: { PAUSE: "300" } }).end();
		const all = progressOf(run);
		expect(all.at(-1)).toEqual(last);
		all.forEach(([done, total, failed], index) => {
			expect(done).toBeLessThanOrEqual(total);
			expect(failed).toBeLessThanOrEqual(done);
			expect(done).toBeGreaterThanOrEqual(all[index - 1]?.[0] ?? 0);
		});
		expect(run.text()).not.toMatch(/\d+ of \d+ done/);
	});

	itOnUnix("T-128: equal names have their file, until only one of them runs", async () => {
		const run = start(["live/equal-names"], { env: { PAUSE: "1000" } });
		const lines = lastPart(await run.until("both", (screen) => count(screen, "→ 3") === 2 && isWhole(screen)));
		const names = [0, 4].map((index) => lines[index].slice(3).replace(/ {2}[\d.]+s$/, ""));
		expect(names.sort()).toEqual(
			[1, 2].map((number) => `live/equal-names-${number}.test.ts > Users of the shop > Get user`)
		);
		await run.end();
		expectClean(run, 0);
	});

	itOnUnix("T-128, T-134: the same file in two projects", async () => {
		const run = start(["live/equal-names"], { config: "live/projects.config.ts", columns: 60 });
		const lines = lastPart(await run.until("both", (screen) => count(screen, "→ 3") === 2 && isWhole(screen)));
		const names = [0, 4].map((index) => lines[index].slice(3).replace(/ {2}[\d.]+s$/, ""));
		expect(names.sort()).toEqual(["|one| Users of the shop > Get user", "|two| Users of the shop > Get user"]);
		expect(lines.at(-1)).toBe(" 0 of 2 done");
		await run.end();
		expectClean(run, 0);
	});

	itOnUnix("T-134: one project of several", async () => {
		const run = start(["live/equal-names", "--project", "one"], { config: "live/projects.config.ts" });
		const lines = lastPart(await run.until("the test case", (screen) => screen.includes("→ 3") && isWhole(screen)));
		expect(lines[0]).toMatch(/^ \S Users of the shop > Get user {2}[\d.]+s$/);
		await run.end();
		expectClean(run, 0);
	});

	itOnUnix("T-113: components that start and stop slowly or not at all", async () => {
		const run = start(["live/components"], { rows: 40, env: { FAIL: "1" } });
		await run.until("a start", (screen) => /\S Slow {2}starting components {2}0\.[2-7]s/.test(screen));
		await run.until("a stop", (screen) => /\S Slow {2}stopping components {2}0\.[2-7]s/.test(screen));
		await run.until("a start that fails", (screen) => /\S No start {2}starting components {2}/.test(screen));

		await run.end();
		expectClean(run, 1);
		expect(run.text()).toMatch(/× live\/components\.test\.ts > No start > Get user/);
		expect(run.text()).toMatch(/× live\/components\.test\.ts > No start > Create user/);
		expect(run.text()).toContain("port is busy");
		expect(run.text()).toMatch(/Failed Suites 1/);
		expect(run.text()).toContain("still in use");
	});

	itOnUnix("T-114: what is printed meanwhile", async () => {
		const run = start(["live/printing"], { config: "live/setup.config.ts" });
		await run.until("a text above the live part", (screen) => /\nline 1\n[\s\S]*\n\n \S Printing/.test(screen));

		await run.end();
		expect(run.exitCode).toBe(0);
		const text = run.text();
		const lines = text.split("\n");
		const rows = lines.filter((line) => /^row \d+$/.test(line));
		expect(rows).toEqual(Array.from({ length: 500 }, (_, index) => `row ${index + 1}`));
		const once = [
			"line 1",
			"line 2",
			"line 3",
			"an error of the test",
			"setup starts",
			"setup waits",
			"setup 1",
			"setup 3",
			"setup ends",
		];
		// The code of the setup may write several texts into one line
		for (const one of once) expect(count(text, one), one).toBe(1);
		expect(text.match(/(?<!Prints )no line end/g)).toHaveLength(1);
		expect(count(text, "setup without a line end")).toBe(1);
		for (const name of ["Prints lines", "Prints an error", "Prints no line end", "Prints a lot"])
			expect(count(text, `✓ live/printing.test.ts > Printing > ${name} `), name).toBe(1);
	});

	itOnUnix("T-114: what tests write leaves no copy of the live part", async () => {
		const run = await start(["live/printing", "-t", "Prints (lines|no line end|an error)"]).end();
		expectClean(run, 0);
		expect(run.text().match(/(?<!Prints )no line end/g)).toHaveLength(1);
		expect(count(run.text(), "an error without console")).toBe(1);
	});

	it("T-115, T-126: Ctrl+C ends the run at once", async () => {
		const run = start(["live/slow"], { env: { PAUSE: "20000" } });
		await run.until("a running step", (screen) => screen.includes("→ 3"));
		run.type("\u0003");
		await run.end();
		expect(run.text()).not.toMatch(RUNNING);
		expect(run.text()).toContain("Find an order");
		expect(run.isCursorVisible).toBe(true);
		expect(run.exitCode).not.toBe(0);
	});

	itOnUnix("T-115, T-122: Ctrl+C in watch mode: the stop is visible, the second one ends at once", async () => {
		const run = start(["live/components"], {
			watch: true,
			config: "live/watch.config.ts",
			columns: 120,
			env: { PAUSE: "20000", STOP: "20000" },
		});
		await run.until("a running step", (screen) => screen.includes("→ 3"));
		run.type("\u0003");
		const lines = await run.until("a stop", (screen) => screen.includes("Slow  stopping components"));
		// T-130: also the lines of the reason why a test was skipped
		expect(lines.join("\n")).toMatch(/\[The test run was aborted by the user\.\n {5}At: /);
		expect(lines.join("\n")).toMatch(/Cancelling test run[\s\S]*↓ [\s\S]*\n\n \S Slow {2}stopping components/);
		run.type("\u0003");
		await run.end();
		expectClean(run, 130);
	});

	itOnUnix("T-115: Vitest does not start", async () => {
		const run = start(["live/slow"], { config: "live/setup.config.ts", env: { FAIL: "1" } });
		await run.end();
		expectClean(run, 1);
		expect(run.text()).toContain("the setup has failed");
	});

	itOnUnix.each([
		["init", 0],
		["start", 0],
		["event", 0],
		["drawing", 1],
		["end", 2],
	])("T-116: an error of the view changes only the view: %s", async (place, done) => {
		const env = { BROKEN: place, PAUSE: "500" };
		const run = await start(["live/slow"], { reporters: ["./live/broken-reporter.ts"], env }).end();
		const text = withoutTimes(run.text());
		const lines = [" ✓ live/slow.test.ts > Orders > Find an order", " ✓ live/slow.test.ts > Orders > Pay an order"];
		lines.splice(done, 0, "The live view stopped: no size, password=***");
		// Without a size the live part cannot be taken away at the end
		const shown = text.split("\n").filter((line) => /^( ✓|The live)/.test(line));
		expect(shown.map((line) => line.replace(" <time>", ""))).toEqual(lines);
		if (place !== "end") expect(text).not.toMatch(RUNNING);
		expect(text).toMatch(/\n Test Files {2}1 passed \(1\)\n/);
		expect(run.isCursorVisible).toBe(true);
		expect(run.exitCode).toBe(0);
	});

	itOnUnix("T-116: the view does not start again in the next run", async () => {
		const reporters = ["./live/broken-reporter.ts"];
		const env = { BROKEN: "start", PAUSE: "100" };
		const run = start(["live/slow"], { watch: true, config: "live/watch.config.ts", reporters, env });
		const isWaiting = (screen: string) => screen.includes("press h to show help");
		expect((await run.until("the first run", isWaiting)).join("\n")).toContain("The live view stopped");
		const from = Date.now();
		run.type("r");
		// Vitest has cleared the window
		const second = await run.until("the second run", (screen) => /RERUN/.test(screen) && isWaiting(screen), from);
		expect(second.join("\n")).toContain("Test Files  1 passed (1)");
		expect(second.join("\n")).not.toContain("The live view");
		run.type("q");
		await run.end();
		expect(run.exitCode).toBe(0);
	});

	itOnUnix.each(["0", "NaN"])("T-133: a terminal that tells the size %s during the run", async (SIZE) => {
		const run = start(["live/slow"], { reporters: ["./live/broken-reporter.ts"], env: { SIZE, PAUSE: "1000" } });
		await run.until("later drawings", (screen) => /Pay an order {2}0\.[5-9]s/.test(screen));
		await run.end();
		expectClean(run, 0);
		expect(run.text()).toContain("✓ live/slow.test.ts > Orders > Pay an order");
	});

	/** Changes the size of the window and waits for a drawing that is right */
	async function resize(run: TerminalRun, columns: number, rows: number, isRight: (screen: string) => boolean) {
		run.resize(columns, rows);
		// Three drawings later
		await run.until(`the size ${columns} x ${rows}`, isRight, Date.now() + 300);
	}

	itOnUnix("T-117: the window changes its size while tests run", async () => {
		const run = start(["live/slow"], { env: { PAUSE: "4000" } });
		await run.until("a running step", (screen) => screen.includes("→ 3"));
		const isRight = (screen: string) =>
			count(screen, "→ 3") === 1 && screen.match(/⠋|⠙|⠹|⠸|⠼|⠴|⠦|⠧|⠇|⠏/g)?.length === 1;
		await resize(run, 60, 24, isRight);
		await resize(run, 45, 20, isRight);
		await resize(run, 100, 24, isRight);
		await resize(run, 35, 24, isRight);
		await resize(run, 80, 12, isRight);
		await resize(run, 120, 30, isRight);

		await run.end();
		expectClean(run, 0);
		expect(count(run.text(), "Pay an order")).toBe(1);
	});

	itOnUnix("T-117: lines that the terminal wraps when the window gets narrower", async () => {
		const run = start(["live/names"], { columns: 120, rows: 40, env: { PAUSE: "3000" } });
		await run.until("all names", (screen) => count(screen, "→ 3") === 4);
		const isRight = (screen: string) => count(screen, "→ 3") === 4 && count(screen, "\n") === 39;
		await resize(run, 50, 40, isRight);
		await resize(run, 35, 40, isRight);
		await resize(run, 100, 40, isRight);

		await run.end();
		expectClean(run, 0);
		expect(
			run
				.text()
				.split("\n")
				.filter((line) => line === "").length
		).toBeLessThanOrEqual(4);
	});

	itOnUnix("T-117: a window with 4 rows has one line", async () => {
		const run = start(["live/slow"], { env: { PAUSE: "2500" } });
		await run.until("a running step", (screen) => screen.includes("→ 3"));
		await resize(
			run,
			80,
			4,
			(screen) => /^ \S 1 running, 1 of 2 done {2}\d\.\ds$/m.test(screen) && !screen.includes("→")
		);
		await resize(run, 80, 24, (screen) => count(screen, "→ 3") === 1);

		await run.end();
		// Lines that had left the window at its top stay there: a terminal cannot take them back
		expect(run.screen().join("\n")).toContain("Pay an order 2");
		expect(count(run.text(), "→ 3")).toBeLessThanOrEqual(1);
		expect(count(run.text(), "running")).toBe(0);
		expect(run.exitCode).toBe(0);
	});

	describe("T-119: colours", () => {
		itOnUnix("none with NO_COLOR, but all signs", async () => {
			const run = start(["live/slow"], { env: { NO_COLOR: "1", PAUSE: "500" } });
			await run.until("steps", (screen) => /✓ 1 Request work[\s\S]*→ 3 Handle/.test(screen));
			await run.end();
			expectClean(run, 0);
			expect(run.output).not.toMatch(COLORS);
		});

		itOnUnix("in a terminal", async () => {
			const run = start(["live/slow"], { env: { PAUSE: "500" } });
			await run.end();
			expect(run.output).toContain("\u001b[36m→ 3 Handle response for work\u001b[39m");
		});

		itOnUnix.each(["false", "0"])("in a terminal with CI=%s", async (CI) => {
			const run = start(["live/slow"], { env: { PAUSE: "500", CI } });
			await run.end();
			expect(run.output).toContain("\u001b[36m→ 3 Handle response for work\u001b[39m");
		});

		itOnUnix("in a pipe with FORCE_COLOR, and no live view", async () => {
			const env = { FORCE_COLOR: "1", NO_COLOR: undefined, PAUSE: "200" };
			const { output } = await runVitest(["live/slow"], { env, reporter: "@testurio/vitest/reporter" });
			expect(output).toMatch(COLORS);
			expect(output).not.toMatch(MOVES);
		});
	});

	itOnUnix.each([["live/states"], ["live/components"], ["live/states", "--retry=1", "-t", "Second try|steps"]])(
		"T-120: the lines that stay are those of the plain view: %s",
		async (...args) => {
			const env = { FAIL: "1", PAUSE: "300" };
			const [live, plain] = [
				await start(args, { env }).end(),
				await start(args, { env, reporters: ["./live/plain-reporter.ts"] }).end(),
			];
			expect(live.output).toMatch(RUNNING);
			expect(plain.output).not.toMatch(RUNNING);
			expect(plain.output).not.toMatch(MOVES);
			expect(withoutTimes(live.text())).toBe(withoutTimes(plain.text()));
			expect(live.exitCode).toBe(plain.exitCode);
		}
	);

	itOnUnix("T-121: `default` beside it", async () => {
		const run = start(["live/slow"], { reporters: ["@testurio/vitest/reporter", "default"], env: { PAUSE: "300" } });
		await run.end();
		expect(count(run.text(), 'TesturioReporter: remove "default" from reporters, both write to the terminal.')).toBe(1);
		expect(run.output).not.toMatch(/→ 3/);
		expect(run.exitCode).toBe(0);
	});

	itOnUnix.each([
		["after", 1],
		["before", 1],
		// It looks like any other path
		["path", 0],
		["collecting", 0],
		["collecting before", 0],
	])("T-132: a reporter of the user that writes to the terminal too: %s", async (OTHER, notes) => {
		const env = { OTHER, PAUSE: "500" };
		const run = await start(["live/slow"], { config: "live/other-reporters.config.ts", reporters: [], env }).end();
		expectClean(run, 0);
		expect(count(run.text(), 'TesturioReporter: remove "CompanyReporter" from reporters')).toBe(notes);
		expect(run.output.includes("→ 3")).toBe(notes === 0);
		expect(count(run.text(), "✓ live/slow.test.ts > Orders > Pay an order")).toBe(1);
	});

	itOnUnix.each([
		["exit", 3],
		["error", 1],
		["rejection", 1],
		["Ctrl+C", 130],
	])("T-131: nothing is lost when the process ends early: %s", async (HOW, exitCode) => {
		const env = { HOW, PAUSE: "20000" };
		const run = start(["live/slow"], { config: "live/ending.config.ts", rows: 40, env });
		if (HOW === "Ctrl+C") {
			await run.until("a running step", (screen) => screen.includes("→ 3") && screen.includes("<60>"));
			run.type("\u0003");
		}
		await run.end();
		// Its line comes at any time, as in the plain view also behind a text without a line end
		const text = run.text().replace(/ ✓ live\/slow\.test\.ts > Orders > Find an order \d+ms\n/, "");
		expect(text).not.toContain("Find an order");
		const [, total] = /^total (\d+)$/m.exec(text) ?? [];
		expect(Number(total), text).toBeGreaterThan(50);
		// All of them, in their order, ten in a line
		const numbers = Array.from({ length: Number(total) }, (_, index) => `<${index + 1}>`);
		expect(text.match(/<\d+>/g)).toEqual(numbers);
		for (let from = 0; from < 50; from += 10) expect(text).toContain(`\n${numbers.slice(from, from + 10).join("")}\n`);
		if (exitCode === 1) expect(text).toContain("the end of the process");
		expect(text).not.toMatch(RUNNING);
		expect(run.isCursorVisible).toBe(true);
		expect(run.exitCode).toBe(exitCode);
	});

	itOnUnix("T-131: a text in pieces looks as in the plain view", async () => {
		const [live, plain] = [
			await start(["live/pieces"]).end(),
			await start(["live/pieces"], { reporters: ["./live/plain-reporter.ts"] }).end(),
		];
		expect(live.output).toMatch(RUNNING);
		expect(plain.text()).toContain("progress 5");
		expect(withoutTimes(live.text())).toBe(withoutTimes(plain.text()));
	});

	itOnUnix.each([
		["tests", {}, "Killed > Create user"],
		["the start of a scenario", { DIE_AT_START: "1" }, "Killed  starting components"],
	])("T-137: a process that is killed does not run any more: %s", async (_, more, name) => {
		const run = start(["live/killed", "live/slow"], { env: { PAUSE: "4000", ...more }, rows: 40 });
		await run.until("both files", (screen) => screen.includes(name) && screen.includes("Pay an order"));
		const lines = lastPart(
			await run.until("one file", (screen) => /Pay an order {2}[2-4]\.\ds/.test(screen) && isWhole(screen))
		);
		expect(lines).toEqual([
			expect.stringMatching(/^ \S Orders > Pay an order {2}[2-4]\.\ds$/),
			expect.stringMatching(/^ {5}✓ 1/),
			expect.stringMatching(/^ {5}✓ 2/),
			expect.stringMatching(/^ {5}→ 3/),
			" 1 of 4 done",
		]);
		await run.end();
		expectClean(run, 1);
	});

	it("T-122: watch mode, two runs and a filter", async () => {
		const run = start(["live/slow"], { watch: true, config: "live/watch.config.ts", env: { PAUSE: "1000" } });
		await run.until("the first run", (screen) => /Pay an order {2}0\.[3-9]s/.test(screen));
		const waiting = await run.until("the end", (screen) => screen.includes("press h to show help"));
		expect(waiting.join("\n")).not.toMatch(RUNNING);

		const from = Date.now();
		run.type("t");
		await run.until("the input", (screen) => /filter|pattern/i.test(screen), from);
		run.type("Pay");
		await run.until("what was typed", (screen) => /\? .*Pay/.test(screen), from);
		run.type("\r");
		await run.until("the second run", (screen) => /Pay an order {2}0\.[3-9]s/.test(screen), from);
		const end = await run.until("its end", (screen) => /1 skipped[\s\S]*press h to show help/.test(screen), from);
		expect(end.join("\n")).not.toMatch(RUNNING);
		run.type("q");
		await run.end();
		expectClean(run, 0);
	});

	it("T-158: errors outside of the scenarios stand below the live view and in Allure", async () => {
		const ALLURE_DIR = path.join(TEMP, randomUUID());
		const env = { ALLURE_DIR, OUTSIDE: "load,reject" };
		try {
			const run = start(["reports/outside"], { reporters: ["./reports/reporter.ts"], rows: 40, env });
			await run.end();
			expectClean(run, 1);
			expect(run.output).toMatch(MOVES);
			expect(run.text()).toMatch(/Unhandled Rejection[\s\S]*nobody waits/);
			const results = readdirSync(ALLURE_DIR).filter((file) => file.endsWith("-result.json"));
			const broken = results
				.map((file) => JSON.parse(readFileSync(path.join(ALLURE_DIR, file), "utf8")))
				.filter(({ status }) => status === "broken");
			expect(broken.map(({ name }) => name).sort()).toEqual([
				"reports/outside/late.test.ts",
				"reports/outside/load.test.ts",
			]);
		} finally {
			rmSync(ALLURE_DIR, { recursive: true, force: true });
		}
	});
});

describe("live view of `testurio run`", { timeout: 60_000 }, () => {
	afterEach(() => {
		for (const run of runs.splice(0)) run.kill();
	});

	const STOPPING = "Stopping. Press Ctrl+C again to end at once.";
	const WATCH = { watch: true, config: "live/watch.config.ts" };
	const openRun = (args: string[], options: ConstructorParameters<typeof TerminalRun>[1] = {}) =>
		start(args, { columns: 120, ...options, command: true });
	const hasStep = (screen: string) => screen.includes("→ 3");

	it("T-110, T-126: the running test case, and only lines that stay at the end", async () => {
		const run = openRun(["live/slow"], { env: { PAUSE: "800" } });
		const lines = lastPart(await run.until("a running step", (screen) => hasStep(screen) && isWhole(screen)));
		expect(lines[0]).toMatch(/^ \S Orders > Pay an order {2}/);
		expect(lines.at(-1)).toBe(" 1 of 2 done");
		await run.end();
		expectClean(run, 0);
		for (const name of ["Find", "Pay"]) expect(count(run.text(), `✓ live/slow.test.ts > Orders > ${name}`)).toBe(1);
		expect(count(run.text(), "Test Files  1 passed (1)")).toBe(1);
	});

	/** The reporters of vitest.config.ts. Those of Vitest in the list must not take the terminal */
	const configured = (view: string) => `base.test.reporters = [new TesturioReporter({ view: "${view}" }), "default"];`;
	const extended = (view: string) =>
		`class Own extends TesturioReporter { constructor() { super({ view: "${view}" }); } }
base.test.reporters = ["dot", new Own()];`;

	interface Choice {
		flag?: string;
		/** `run.view` */
		config?: string;
		/** In vitest.config.ts */
		reporter?: string;
		env?: Record<string, string>;
	}

	it.each<[string, Choice, boolean]>([
		["run.view: plain", { config: "plain" }, false],
		["the flag wins over run.view", { flag: "live", config: "plain" }, true],
		["--view auto wins over run.view", { flag: "auto", config: "plain" }, true],
		["the option of a TesturioReporter", { reporter: configured("plain") }, false],
		["run.view wins over the option of a TesturioReporter", { config: "live", reporter: configured("plain") }, true],
		["the option of a class that extends TesturioReporter", { reporter: extended("plain") }, false],
		["run.view wins over the option of the class", { config: "live", reporter: extended("plain") }, true],
		["the flag wins over the option of the class", { flag: "plain", reporter: extended("live") }, false],
		["CI", { env: { CI: "1" } }, false],
		["a CI that is switched off", { env: { CI: "0" } }, true],
		["--view live in CI", { flag: "live", env: { CI: "1" } }, true],
	])("T-109: which value counts: %s", async (_, { flag, config, reporter, env }, isLive) => {
		const args = ["live/slow", ...(flag ? ["--view", flag] : [])];
		if (config) args.push("-c", configFile(`{ view: "${config}" }`));
		const options = reporter ? { config: projectConfig(newFolder(), reporter) } : {};
		const run = await openRun(args, { ...options, env: { PAUSE: "400", ...env } }).end();
		expectClean(run, 0);
		expect(RUNNING.test(run.output), run.text()).toBe(isLive);
		if (!isWindows) expect(MOVES.test(run.output)).toBe(isLive);
		expect(run.text()).not.toContain("remove ");
		expect(count(run.text(), "✓ live/slow.test.ts > Orders > Pay an order")).toBe(1);
	});

	it("T-109: beside --reporter dot there is no live view", async () => {
		const config = configFile('{ view: "live" }');
		const run = await openRun(["live/slow", "--reporter", "dot", "-c", config], { env: { PAUSE: "400" } }).end();
		expectClean(run, 0);
		expect(run.output).not.toMatch(RUNNING);
		expect(run.text()).not.toContain("live view");
		expect(run.text()).toMatch(/Tests {2}2 passed/);
	});

	itOnUnix.each([
		["live", {}],
		["plain", {}],
		["live", WATCH],
	])("T-115: after Ctrl+C each test case has one line: %s %j", async (view, options) => {
		const files = ["live/slow", "live/components", "--parallel", "--view", view];
		const run = openRun(files, { ...options, env: { PAUSE: "20000" } });
		await run.until("the first line", (screen) => screen.includes("Find an order "));
		// Both files wait in a step
		await (view === "live" ? run.until("two steps", (screen) => count(screen, "→ 3") === 2) : delay(2000));
		run.type("\u0003");
		await run.end();
		expectClean(run, 130);
		for (const name of ["Find an order", "Pay an order", "Get user"]) expect(count(run.text(), `> ${name} `)).toBe(1);
		expect(run.text()).toMatch(/Tests {2}1 passed \| 2 skipped \(3\)/);
	});

	it("T-115, T-126: Ctrl+C: the text stands above the live part, and the stop is visible", async () => {
		const run = openRun(["live/components"], { env: { PAUSE: "20000", STOP: "1000" } });
		await run.until("a running step", hasStep);
		run.type("\u0003");
		const screen = await run.until("a stop", (text) => text.includes("Slow  stopping components") && isWhole(text));
		expect(screen.join("\n").trimEnd()).toMatch(
			/\nStopping\. Press Ctrl\+C again to end at once\.\n[\s\S]*\n\n \S Slow {2}stopping components {2}[\d.]+m?s\n 1 of 1 done$/
		);
		await run.end();
		expectClean(run, 130);
		expect(count(run.text(), STOPPING)).toBe(1);
		expect(run.text()).not.toMatch(/\^C|stopping components|of 1 done/);
	});

	itOnUnix.each([
		["", {}, STOPPING],
		["in watch mode", WATCH, "Cancelling test run. Press CTRL+c again to exit forcefully."],
	])("T-115: Ctrl+C while components start %s", async (_, options, text) => {
		const run = openRun(["live/components"], options);
		await run.until("a start", (screen) => screen.includes("Slow  starting components"));
		run.type("\u0003");
		const isBoth = (screen: string) => screen.indexOf("starting components") > screen.indexOf(text);
		await run.until("the start below the text", (screen) => screen.includes(text) && isBoth(screen));
		await run.until("the stop below the text", (screen) => screen.includes("Slow  stopping components"));
		await run.end();
		expectClean(run, 130);
		expect(count(run.text(), text)).toBe(1);
	});

	it.each([
		["", {}, STOPPING],
		["in watch mode", WATCH, "Cancelling test run."],
	])("T-115: a second Ctrl+C leaves a clean terminal %s", async (_, options, text) => {
		const run = openRun(["live/components"], { ...options, env: { PAUSE: "20000", STOP: "20000" } });
		await run.until("a running step", hasStep);
		run.type("\u0003");
		await run.until("a stop", (screen) => /stopping components {2}0\.[5-9]s/.test(screen));
		const from = Date.now();
		run.type("\u0003");
		await run.end();
		expect(Date.now() - from).toBeLessThan(2000);
		expectClean(run, 130);
		expect(count(run.text(), text)).toBe(1);
		expect(run.text()).not.toMatch(/stopping components|of 1 done/);
	});

	itOnUnix.each([
		["Ctrl+C that npm sends once more", "SIGINT", {}, 130],
		["SIGTERM", "SIGTERM", {}, 143],
		["SIGTERM in watch mode", "SIGTERM", WATCH, 143],
	] as const)("T-115: %s", async (_, signal, options, exitCode) => {
		// Without the handler for SIGTERM of coverage-at-exit.mjs, which ends the process
		const run = openRun(["live/components"], { ...options, env: { PAUSE: "20000", NODE_OPTIONS: undefined } });
		await run.until("a running step", hasStep);
		if (signal === "SIGINT") {
			run.type("\u0003");
			await delay(30);
		}
		process.kill(run.pid, signal);
		await run.until("a stop", (screen) => screen.includes(STOPPING) && screen.includes("Slow  stopping components"));
		await run.end();
		expectClean(run, exitCode);
		expect(count(run.text(), STOPPING)).toBe(1);
	});

	describe("T-138: a key while the first run gets ready starts a second one", () => {
		const PARALLEL = "live/parallel-*.test.ts";
		const open = (FILES: string, args: string[] = [], env: Record<string, string> = {}) => {
			const RECORD = path.join(newFolder(), "records.jsonl");
			const options = { watch: true, config: "live/overlap.config.ts", rows: 50, env: { RECORD, FILES, ...env } };
			const run = openRun(args, options);
			const events = () => readRecords(RECORD, { keep: true }).map(({ event }) => event);
			const until = (event: string, times = 1) =>
				expect
					.poll(() => events().filter((one) => one === event).length, { timeout: 40_000 })
					.toBeGreaterThanOrEqual(times);
			return { run, events, until };
		};
		const close = async (run: TerminalRun, exitCode = 0) => {
			// The one of the first run stands above the lines of the second one
			await expect.poll(() => lastPart(run.screen()).join("\n"), { timeout: 20_000 }).toContain("press q to quit");
			run.type("q");
			await run.end();
			expectClean(run, exitCode);
		};
		const NAMES = ["Create an order", "Pay an order", "Cancel an order", "Log in", "Log out"];

		itOnUnix.each([
			["live", ["--view", "live"]],
			["plain", ["--view", "plain"]],
			["beside --reporter dot", ["--reporter", "dot"]],
		])("no result is lost: %s", async (view, flags) => {
			const { run, events, until } = open(PARALLEL, flags);
			await until("run 1 gets ready");
			run.type("\r");
			await until("run ends", 2);
			await close(run);

			// The reporters of testurio get the first run to its end, then the second one
			const reports = events().filter((event) => event.includes("report"));
			const [first, second] = [reports.slice(0, 4), reports.slice(4)].map((list) => list.sort());
			expect(first).toEqual(["end of report Orders", "end of report Users", "report Orders", "report Users"]);
			expect(second).toEqual(first);
			if (view === "beside --reporter dot") return;
			for (const name of NAMES) expect(count(run.text(), `> ${name} `), name).toBe(2);
			const isSecond = (screen: string) => RUNNING.test(screen) && count(screen, " ✓ live/") >= NAMES.length;
			expect(run.screens.some(({ screen }) => isSecond(screen.join("\n")))).toBe(view === "live");
		});

		itOnUnix("Ctrl+C in the first run", async () => {
			const { run, events, until } = open("live/components.test.ts", [], { PAUSE: "20000" });
			await until("run 1 gets ready");
			run.type("\r");
			await run.until("a running step", hasStep);
			run.type("\u0003");
			await run.end();
			expectClean(run, 130);
			const times = (name: string) => events().filter((event) => event === name).length;
			expect(times("start slow")).toBe(times("stop slow"));
			expect(times("begin get user")).toBe(1);
		});

		itOnUnix("the first run fails before its first test: the next one does not wait forever", async () => {
			const { run, until } = open(PARALLEL, [], { START_FAILS: "1" });
			await run.until("the error", (screen) => screen.includes("Nobody can be reached"));
			run.type("\r");
			await until("run ends");
			await close(run, 1);
			for (const name of NAMES) expect(count(run.text(), `> ${name} `), name).toBe(1);
		});
	});

	it.each<[string, string[], RegExp]>([
		["a broken vitest.config.ts", [], /my config is broken/],
		["a wrong filter", ["-t", "["], /Invalid regular expression/],
		["a wrong project", ["--", "--project", "nobody"], /No projects matched/],
	])("T-139: an error before the start leaves no hidden cursor: %s", async (_, args, text) => {
		const broken = projectConfig(newFolder(), 'throw new Error("my config is broken");');
		const run = await openRun(["live/slow", ...args], args.length === 0 ? { config: broken } : {}).end();
		expect(run.text()).toMatch(text);
		expectClean(run, 1);
	});

	itOnUnix("T-139: Ctrl+C while the config loads leaves no hidden cursor", async () => {
		const RECORD = path.join(newFolder(), "records.jsonl");
		const run = openRun(["live/slow"], { config: "interrupt/slow.config.ts", env: { RECORD, HANGS: "config" } });
		await expect.poll(() => readRecords(RECORD, { keep: true }).length, { timeout: 40_000 }).toBe(1);
		run.type("\u0003");
		await run.end();
		expectClean(run, 130);
	});
});
