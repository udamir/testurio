/**
 * Components with `lifetime: "run"` in `testurio run`, without any setting of the user.
 */

import { mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunOptions, runVitest, TEMP, type VitestRun } from "../helpers/run-vitest";

const FILES = ["kept/a.test.ts", "kept/b.test.ts", "kept/c.test.ts"];
const PROJECTS = "command/isolated/isolated.config.ts";

const run = (args: string[], options?: RunOptions) => runVitest(args, { ...options, command: true });
const lives = (run: VitestRun) => run.events.filter((event) => /^(start|stop) run$/.test(event));
const ONCE = ["start run", "stop run"];

describe("T-99: kept components of the command", { timeout: 90_000 }, () => {
	it("one start for three files, and the line of --verbose", async () => {
		const result = await run([...FILES, "--verbose"]);
		expect(result.exitCode).toBe(0);
		expect(result.pids.size).toBe(1);
		expect(lives(result)).toEqual(ONCE);
		expect(result.output.match(/^Test files share one process: .*$/gm)).toEqual([
			'Test files share one process: lifetime "run" in kept/components.ts',
		]);
	});

	it("files without them have a process of their own", async () => {
		const result = await run(["command/one-port", "command/isolated/mock"]);
		expect(result.exitCode).toBe(0);
		expect(result.pids.size).toBe(4);
	});

	it("both in two projects: the other one stays isolated", async () => {
		const result = await run([], { config: PROJECTS });
		expect(result.exitCode, result.output).toBe(0);
		expect(result.named("passed")).toHaveLength(14);
		expect(lives(result)).toEqual(ONCE);
	});

	it("beside a project with parallel files", async () => {
		const result = await run([], { config: PROJECTS, env: { THIRD_PROJECT: "1" } });
		expect(result.exitCode, result.output).toBe(0);
		expect(lives(result)).toEqual(ONCE);
	});

	it("one file of a project beside the files of another", async () => {
		const result = await run(["kept/a", "mock"], { config: PROJECTS });
		expect(result.exitCode, result.output).toBe(0);
		expect(lives(result)).toEqual(ONCE);
	});

	it.each<[string, string[], RunOptions]>([
		["in a project", [], { config: PROJECTS, env: { ISOLATE: "1" } }],
		["on the command line", ["--", "--isolate"], {}],
	])("`isolate: true` of the user %s", async (_, args, options) => {
		const result = await run([...FILES, ...args], options);
		expect(result.exitCode).toBe(1);
		expect(lives(result)).toEqual([]);
		expect(result.output).toContain(
			'  Fix: add these lines to "test" in vitest.config.ts, or use lifetime: "file".\n    isolate: false,\n'
		);
		expect(result.output).not.toContain("fileParallelism");
	});

	it("`isolate: false` of the user", async () => {
		const result = await run(FILES, { config: PROJECTS, env: { ISOLATE: "0" } });
		expect(result.exitCode).toBe(0);
		expect(lives(result)).toEqual(ONCE);
	});

	it("--parallel with three files", async () => {
		const result = await run([...FILES, "--parallel", "--verbose"]);
		expect(result.output).not.toContain("share one process");
		expect(result.exitCode).toBe(1);
		expect(lives(result)).toEqual([]);
		expect(result.output).toMatch(
			/has lifetime "run", but test files run at the same time.*\n +Fix: use --no-parallel, or use lifetime: "file"\./
		);
	});

	it.each([[[]], [["--parallel"]]])("one file, %j", async (flags) => {
		const result = await run([FILES[0], ...flags, "--verbose"]);
		expect(result.output).not.toContain("share one process");
		expect(result.exitCode).toBe(0);
		expect(lives(result)).toEqual(ONCE);
	});

	it("a lifetime from a variable is not found: an error, no silent restart", async () => {
		const result = await run(["command/hidden"]);
		expect(result.exitCode).toBe(1);
		expect(result.events).toEqual([]);
		expect(result.output).toContain('Server "hidden server" has lifetime "run", but each test file runs');
		const allowed = await run(["command/hidden", "--", "--no-isolate"]);
		expect(allowed.exitCode).toBe(0);
	});

	it.each([1, 2])("--shard %i/2: one start for each shard", async (shard) => {
		const result = await run([...FILES, "kept/file-level", "--shard", `${shard}/2`]);
		expect(result.exitCode).toBe(0);
		expect(lives(result)).toEqual(ONCE);
	});

	it.each(["forks", "threads"])("a failed stop fails the run: %s", async (pool) => {
		const folder = path.join(TEMP, `errors-${pool}-${process.pid}`);
		mkdirSync(folder, { recursive: true });
		onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
		const env = { STOP_ERROR: "run", TMPDIR: folder, TEMP: folder };
		const result = await run([...FILES, "--", "--pool", pool], { env });
		expect(readdirSync(folder).filter((name) => name.startsWith("testurio"))).toEqual([]);
		expect(result.named("failed")).toEqual([]);
		expect(result.output.match(/Server "run server" did not stop cleanly: still in use\./g)).toHaveLength(1);
		expect(result.exitCode).toBe(1);
	});

	it("a process for all files has one handler of signals, also when the package is loaded for each file", async () => {
		// The sources are loaded by Vite, as in a repository that contains the package
		const env = { TESTURIO_DIST: undefined };
		const result = await run(["command/handlers", "--", "--no-isolate"], { env });
		expect(result.only("handlers")).toEqual(["handlers 1", "handlers 1", "handlers 1"]);
	});

	it("with coverage", async () => {
		const result = await run([...FILES, "--coverage", "--", "--coverage.reporter=text-summary"]);
		expect(result.exitCode, result.output).toBe(0);
		expect(lives(result)).toEqual(ONCE);
	});
});
