/**
 * Components with a `lifetime` in several test files of Vitest.
 */

import { describe, expect, it } from "vitest";
import { runVitest, type VitestRun } from "../helpers/run-vitest";

const FILES = ["kept/a.test.ts", "kept/b.test.ts", "kept/c.test.ts"];
const ONE_PROCESS = ["--no-isolate", "--no-file-parallelism"];
const SETTINGS = "    fileParallelism: false,\n    isolate: false,";

/** Start and stop of the kept components */
const kept = (run: VitestRun) => run.only("start", "stop").filter((event) => / (run|file)$/.test(event));
const perFile = ["start file", "stop file"];

describe("Kept components", { timeout: 60_000 }, () => {
	it("T-95: run once for all files, or once for each file", async () => {
		const run = await runVitest([...FILES, ...ONE_PROCESS]);

		expect(run.exitCode).toBe(0);
		expect(run.named("passed")).toHaveLength(12);
		expect(run.pids.size).toBe(1);
		expect(kept(run)).toEqual(["start run", ...perFile, ...perFile, ...perFile, "stop run"]);
		// After the components of the scenarios, and after the last test case of the file
		for (const [index, event] of run.events.entries()) {
			if (event === "stop file") expect(run.events[index - 1]).toMatch(/^end \w 4$/);
		}
	});

	it.each([
		[
			"a failed test",
			[],
			{ FAIL: "b" },
			["b one > proxy"],
			["start run", ...perFile, ...perFile, ...perFile, "stop run"],
		],
		["a retry", ["--retry=1"], { FLAKY: "b" }, [], ["start run", ...perFile, ...perFile, ...perFile, "stop run"]],
		["a filter for one scenario", ["-t", "b two"], {}, [], ["start run", ...perFile, "stop run"]],
	])("T-95: %s", async (_, options, env, failed, events) => {
		const run = await runVitest([...FILES, ...ONE_PROCESS, ...options], { env });
		expect(run.exitCode).toBe(failed.length);
		expect(run.named("failed")).toEqual(failed);
		expect(kept(run)).toEqual(events);
	});

	it("T-95: --bail stops them", async () => {
		const run = await runVitest([...FILES, ...ONE_PROCESS, "--bail=1"], { env: { FAIL: "a" } });
		expect(run.exitCode).toBe(1);
		const events = kept(run);
		expect([events[0], events.at(-1)]).toEqual(["start run", "stop run"]);
		expect(events.filter((event) => event === "start file")).toHaveLength(
			events.filter((event) => event === "stop file").length
		);
	});

	it("T-95: nothing starts without a test of a scenario", async () => {
		const run = await runVitest(["kept/file-level.test.ts", ...ONE_PROCESS, "-t", "plain"]);
		expect(run.exitCode).toBe(0);
		expect(run.named("passed")).toEqual(["plain"]);
		expect(run.events).toEqual([]);
	});

	it("T-95: a scenario at the level of the file", async () => {
		const run = await runVitest(["kept/file-level.test.ts", ...ONE_PROCESS]);
		expect(run.exitCode).toBe(0);
		expect(kept(run)).toEqual(["start run", ...perFile, "stop run"]);
	});

	it.each([
		["files at the same time", ["--maxWorkers=3"], "but test files run at the same time, each in its own process."],
		["files at the same time, not isolated", ["--no-isolate", "--maxWorkers=3"], "but test files run at the same time"],
		["one file after another", ["--no-file-parallelism"], "but each test file runs in its own process"],
	])('T-96: "run" never starts a second time: %s', async (_, options, text) => {
		const run = await runVitest([...FILES, ...options]);

		expect(run.exitCode).toBe(1);
		expect(kept(run).filter((event) => event === "start run")).toHaveLength(1);
		expect(run.named("passed")).toHaveLength(4);
		expect(run.named("failed")).toHaveLength(8);
		for (const name of run.named("failed")) {
			const [error] = run.tests.get(name)?.errors ?? [];
			expect(error).toContain(`UsageError: Server "run server" has lifetime "run", ${text}`);
			expect(error).toContain(SETTINGS);
			expect(error).not.toContain("pool");
		}
	});

	it("T-96: a pool that loads the modules again for each file is named too", async () => {
		const run = await runVitest([...FILES, ...ONE_PROCESS, "--pool=vmForks"]);
		expect(run.exitCode).toBe(1);
		expect(run.output).toContain(`${SETTINGS}\n    pool: "forks",`);
	});

	it("T-96: one file, and components with other lifetimes, need no settings", async () => {
		const [one, others] = await Promise.all([
			runVitest(["kept/a.test.ts"]),
			runVitest(["unkept/d.test.ts", "unkept/e.test.ts", "basic.test.ts"]),
		]);
		expect(one.exitCode).toBe(0);
		expect(kept(one)).toEqual(["start run", ...perFile, "stop run"]);
		expect(others.exitCode).toBe(0);
		expect(kept(others).sort()).toEqual(["start file", "start file", "stop file", "stop file"]);
	});

	it('T-97: a "file" component that fails to stop fails its file', async () => {
		const run = await runVitest([...FILES, ...ONE_PROCESS], { env: { STOP_ERROR: "file" } });
		expect(run.exitCode).toBe(1);
		expect(run.named("passed")).toHaveLength(12);
		expect(run.output).toContain("Failed Suites 3");
		expect(run.output).toContain('Server "file server" did not stop cleanly: still in use.');
	});

	it('T-97: a "run" component that fails to stop is written to stderr, after the last result', async () => {
		const run = await runVitest([...FILES, ...ONE_PROCESS], { env: { STOP_ERROR: "run" } });
		expect(run.exitCode).toBe(0);
		expect(run.output).toContain('Server "run server" did not stop cleanly: still in use.');
	});
});
