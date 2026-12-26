/**
 * The live view in a terminal: real runs of Vitest, and what the window shows meanwhile.
 */

import { afterEach, describe, expect, it } from "vitest";
import { TerminalRun } from "../helpers/run-in-terminal";
import { runVitest } from "../helpers/run-vitest";

const RUNNING = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/;
const ESC = "\u001b";
/** Codes that move the cursor or erase */
const MOVES = new RegExp(`${ESC}\\[\\d*[A-HJK]`);
const COLORS = new RegExp(`${ESC}\\[[\\d;]*m`);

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
		const lines = lastPart(await run.until("half a second", (screen) => /Pay an order {2}0\.[5-9]s/.test(screen)));
		expect(lines).toEqual([
			expect.stringMatching(/^ [⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] Orders > Pay an order {2}0\.\ds$/),
			expect.stringMatching(/^ {5}✓ 1 Request work {2}\d+ms$/),
			expect.stringMatching(/^ {5}✓ 2 Handle request work {2}\d+ms$/),
			expect.stringMatching(/^ {5}→ 3 Handle response for work {2}0\.\ds$/),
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

	it("T-104: names that are long, wide, or have codes and secrets", async () => {
		const run = start(["live/names"], { rows: 24, columns: 45, env: { PAUSE: "600" } });
		const lines = lastPart(await run.until("all names", (screen) => count(screen, "→ 3") === 4));
		// One line of the window for each, with its time
		expect(lines).toHaveLength(16);
		for (const line of lines) expect(line).toMatch(/ {2}[\d.]+m?s$/);
		expect(lines.join("\n")).toContain("password=***");

		await run.end();
		expectClean(run, 0);
	});

	it("T-112, T-126: every way in which a test case can end", async () => {
		const run = start(["live/states", "--retry=1"], { rows: 50 });
		const retry = lastPart(
			await run.until("a retry", (screen) => /Second try \(retry x1\) .*\n.*1 Request/.test(screen))
		);
		expect(retry[0]).toMatch(/^ \S Retry > Second try \(retry x1\) {2}/);
		expect(
			lastPart(await run.until("a test without steps", (screen) => /\S Ordinary > without steps/.test(screen)))
		).toHaveLength(1);

		await run.end();
		expectClean(run, 1);
		const text = withoutTimes(run.text());
		expect(text).toContain(" ✓ live/states.test.ts > Orders > Pay an order <time>\n");
		expect(text).toMatch(
			/ × live\/states\.test\.ts > Orders > Check an order <time> \(retry x1\)\n {3}→ [\s\S]*?\n {5}✓ 1 Request work\n/
		);
		expect(text).toMatch(/\n {5}✗ 3 Handle response for work\n {5}↓ 4 Request work\n/);
		expect(text).toMatch(/\n {5}! 3 Handle response for work\n/);
		expect(text).toMatch(/↓ \S+ > Orders > Checkout > Buy (<time> )?\["Log in" failed\]\n/);
		expect(text).toContain("✓ live/states.test.ts > Retry > Second try <time> (retry x1)");
		expect(text).toMatch(/was never called/);
		expect(text).toMatch(/Warnings {2}1$/m);
		// Neither the file, which is loaded, nor a hook of the user
		const running = run.screens
			.filter(({ screen }) => screen.join("\n").includes("✓ live"))
			.map(({ screen }) => screen);
		expect(running.length).toBeGreaterThan(10);
		expect(running.flat().filter((line) => /^ \S (live\Wstates.test.ts$|Ordinary {2}st)/.test(line))).toEqual([]);
	});

	it("T-113: components that start and stop slowly or not at all", async () => {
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

	it("T-114: what is printed meanwhile", async () => {
		const run = start(["live/printing"], { config: "live/setup.config.ts" });
		await run.until("a text above the live part", (screen) => /\nline 2\n[\s\S]*\n\n \S Printing/.test(screen));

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

	it("T-114: what tests write leaves no copy of the live part", async () => {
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

	it("T-115, T-122: Ctrl+C in watch mode: the stop is visible, the second one ends at once", async () => {
		const run = start(["live/components"], { watch: true, env: { PAUSE: "20000", STOP: "20000" } });
		await run.until("a running step", (screen) => screen.includes("→ 3"));
		run.type("\u0003");
		const lines = await run.until("a stop", (screen) => screen.includes("Slow  stopping components"));
		expect(lines.join("\n")).toMatch(/Cancelling test run[\s\S]*↓ [\s\S]*\n\n \S Slow {2}stopping components/);
		run.type("\u0003");
		await run.end();
		expectClean(run, 130);
	});

	it("T-115: Vitest does not start", async () => {
		const run = start(["live/slow"], { config: "live/setup.config.ts", env: { FAIL: "1" } });
		await run.end();
		expectClean(run, 1);
		expect(run.text()).toContain("the setup has failed");
	});

	it("T-116: an error of the view changes only the view", async () => {
		const run = start(["live/slow"], { reporters: ["./live/broken-reporter.ts"] });
		await run.end();
		expectClean(run, 0);
		const text = withoutTimes(run.text());
		expect(text).toContain(
			[
				" ✓ live/slow.test.ts > Orders > Find an order <time>",
				"The live view stopped: no size, password=***",
				" ✓ live/slow.test.ts > Orders > Pay an order <time>",
				"",
				" Test Files  1 passed (1)",
			].join("\n")
		);
	});

	/** Changes the size of the window and waits for a drawing that is right */
	async function resize(run: TerminalRun, columns: number, rows: number, isRight: (screen: string) => boolean) {
		run.resize(columns, rows);
		// Three drawings later
		await run.until(`the size ${columns} x ${rows}`, isRight, Date.now() + 300);
	}

	it("T-117: the window changes its size while tests run", async () => {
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

	it("T-117: lines that the terminal wraps when the window gets narrower", async () => {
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

	it("T-117: a window with 4 rows has one line", async () => {
		const run = start(["live/slow"], { env: { PAUSE: "2500" } });
		await run.until("a running step", (screen) => screen.includes("→ 3"));
		await resize(run, 80, 4, (screen) => /^ \S 1 running {2}\d\.\ds$/m.test(screen) && !screen.includes("→"));
		await resize(run, 80, 24, (screen) => count(screen, "→ 3") === 1);

		await run.end();
		// Lines that had left the window at its top stay there: a terminal cannot take them back
		expect(run.screen().join("\n")).toContain("Pay an order 2");
		expect(count(run.text(), "→ 3")).toBeLessThanOrEqual(1);
		expect(count(run.text(), "running")).toBe(0);
		expect(run.exitCode).toBe(0);
	});

	describe("T-119: colours", () => {
		it("none with NO_COLOR, but all signs", async () => {
			const run = start(["live/slow"], { env: { NO_COLOR: "1", PAUSE: "500" } });
			await run.until("steps", (screen) => /✓ 1 Request work[\s\S]*→ 3 Handle/.test(screen));
			await run.end();
			expectClean(run, 0);
			expect(run.output).not.toMatch(COLORS);
		});

		it("in a terminal", async () => {
			const run = start(["live/slow"], { env: { PAUSE: "500" } });
			await run.end();
			expect(run.output).toContain("\u001b[36m→ 3 Handle response for work\u001b[39m");
		});

		it("in a pipe with FORCE_COLOR, and no live view", async () => {
			const env = { FORCE_COLOR: "1", NO_COLOR: undefined, PAUSE: "200" };
			const { output } = await runVitest(["live/slow"], { env, reporter: "@testurio/vitest/reporter" });
			expect(output).toMatch(COLORS);
			expect(output).not.toMatch(MOVES);
		});
	});

	it.each([
		["live/states"],
		["live/components"],
		["live/states", "--retry=1", "-t", "Second try|steps"],
	])("T-120: the lines that stay are those of the plain view: %s", async (...args) => {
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
	});

	it("T-121: `default` beside it", async () => {
		const run = start(["live/slow"], { reporters: ["@testurio/vitest/reporter", "default"], env: { PAUSE: "300" } });
		await run.end();
		expect(count(run.text(), 'TesturioReporter: remove "default" from reporters, both write to the terminal.')).toBe(1);
		expect(run.output).not.toMatch(/→ 3/);
		expect(run.exitCode).toBe(0);
	});

	it("T-122: watch mode, two runs and a filter", async () => {
		const run = start(["live/slow"], { watch: true, env: { PAUSE: "1000" } });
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
});
