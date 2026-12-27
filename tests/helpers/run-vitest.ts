/**
 * Runs files of tests/fixtures/vitest in a Vitest of its own and tells what happened.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = path.resolve(import.meta.dirname, "../..");
export const FIXTURES = path.join(ROOT, "tests/fixtures/vitest");
export const TEMP = path.join(ROOT, "temp/vitest-runs");

export const OWN_REPORTER = "./reports/reporter.ts";

export interface RanTest {
	/** "passed", "failed", or "skipped" for each reason that a test did not run */
	status: string;
	errors: string[];
	file: string;
}

export interface VitestRun {
	exitCode: number | null;
	/** Both streams */
	output: string;
	/** By the full name: names of the describes and the test with " > " in between */
	tests: Map<string, RanTest>;
	/** What the fixtures recorded, in its order */
	events: string[];
	/** Processes that recorded something */
	pids: Set<number>;
	/** Names of the tests with this status, in the order of the file */
	named(status: string): string[];
	/** The events that start with one of these words */
	only(...words: string[]): string[];
}

export interface RunOptions {
	env?: Record<string, string | undefined>;
	config?: string;
	/** Beside the one of JSON. Default: verbose */
	reporter?: string;
	/** With `testurio run`. Its own reporter prints */
	command?: boolean;
	/** Default: the fixtures */
	cwd?: string;
}

interface Report {
	testResults: Array<{
		name: string;
		assertionResults: Array<{
			ancestorTitles: string[];
			title: string;
			status: string;
			failureMessages: string[] | null;
		}>;
	}>;
}

/** Not that of the root: see package-vitest.mts */
export const VITEST = path.join(ROOT, "packages/vitest/node_modules/vitest/vitest.mjs");

/** Variables that tell a Vitest that it is a part of this one */
const INHERITED = /^(VITEST|TEST$|VITE_|NODE_ENV$|NODE_OPTIONS$|CI$|GITHUB_|TINYPOOL)/;

export function cleanEnv(): NodeJS.ProcessEnv {
	return Object.fromEntries(Object.entries(process.env).filter(([name]) => !INHERITED.test(name)));
}

/**
 * With `--coverage` Node writes that of the child processes too. It needs the built packages, because Vite changes the
 * places of the sources.
 */
export const COVERAGE: NodeJS.ProcessEnv = process.env.NODE_V8_COVERAGE
	? {
			TESTURIO_DIST: "1",
			NODE_OPTIONS: `--import=${pathToFileURL(path.join(import.meta.dirname, "coverage-at-exit.mjs")).href}`,
		}
	: {};

/** A child ends before the test that waits for it (ms) */
const RUN_LIMIT = 55_000;

/**
 * On a loaded computer Vitest itself, also without testurio, sometimes ends like this after its last test: a library
 * of Vite in machine code fails at the exit, now and then in two threads at once, which mix their lines. Such a run is
 * repeated, see repeatAfterCrash().
 */
const NATIVE_CRASH = /^memory allocation of .*\d+ bytes failed/m;

const MAX_REPEATS = 2;

/** Each repeat leaves a line on stderr */
export async function repeatAfterCrash<T extends { output: string }>(run: () => T | Promise<T>): Promise<T> {
	for (let repeat = 1; ; repeat++) {
		const result = await run();
		const [crash] = NATIVE_CRASH.exec(result.output) ?? [];
		if (!crash) return result;
		if (repeat > MAX_REPEATS) throw new Error(`Vitest crashed ${repeat} times:\n${result.output}`);
		process.stderr.write(`Vitest crashed at its exit (${crash}), repeat ${repeat} of ${MAX_REPEATS}\n`);
	}
}

/** @param args - Files, as a part of their path, and options of Vitest */
export function runVitest(args: string[], options?: RunOptions): Promise<VitestRun> {
	return repeatAfterCrash(() => runOnce(args, options));
}

async function runOnce(args: string[], options: RunOptions = {}): Promise<VitestRun> {
	const { env, config, reporter = "verbose" } = options;
	mkdirSync(TEMP, { recursive: true });
	const base = path.join(TEMP, randomUUID());
	const [reportFile, recordFile] = [`${base}.json`, `${base}.jsonl`];
	const configFile = path.join(FIXTURES, config ?? "vitest.config.ts");
	const json = ["--reporter=json", `--outputFile.json=${reportFile}`];
	const command = args[0] === "list" ? args : ["run", ...args, `--reporter=${reporter}`, ...json];
	const variables = { RECORD: recordFile, ...(options.command && COMMAND_ENV), ...env };
	const { exitCode, output } = await runNode(
		options.command
			? commandArguments(args, [...json, "--config", configFile])
			: vitestArguments([...command, "--config", configFile]),
		variables,
		{ cwd: options.cwd }
	);

	const report: Report = existsSync(reportFile) ? JSON.parse(readFileSync(reportFile, "utf8")) : { testResults: [] };
	const records = readRecords(recordFile);
	rmSync(reportFile, { force: true });

	const tests = new Map<string, RanTest>();
	for (const { name, assertionResults } of report.testResults) {
		for (const { ancestorTitles, title, status, failureMessages } of assertionResults) {
			tests.set([...ancestorTitles, title].join(" > "), {
				status,
				errors: failureMessages ?? [],
				file: path.relative(FIXTURES, name).replaceAll("\\", "/"),
			});
		}
	}
	return {
		exitCode,
		output,
		tests,
		events: records.map(({ event }) => event),
		pids: new Set(records.map(({ pid }) => pid)),
		only: (...words) => records.map(({ event }) => event).filter((event) => words.includes(event.split(" ")[0])),
		named: (status) => [...tests].filter(([, test]) => test.status === status).map(([name]) => name),
	};
}

/** For Node: Vitest itself */
export function vitestArguments(args: readonly string[]): string[] {
	return [VITEST, ...args];
}

/** The command loads the built packages, and the tests must have the same */
export const COMMAND_ENV = { TESTURIO_DIST: "1" };

/** For Node: `testurio run` with these arguments, and more options of Vitest behind `--` */
export function commandArguments(args: readonly string[], more: readonly string[] = []): string[] {
	checkBuilt(["cli", "vitest"]);
	const bin = path.join(ROOT, "packages/cli/dist/bin.js");
	return [bin, "run", ...args, ...(more.length > 0 && !args.includes("--") ? ["--"] : []), ...more];
}

/** No test builds the packages: others use them at the same time */
export function checkBuilt(names: readonly string[]): void {
	for (const name of names) {
		const [built, changed] = ["dist", "src"].map((folder) => newestFile(path.join(ROOT, "packages", name, folder)));
		if (built < changed) throw new Error(`packages/${name}/dist is older than its sources. Run: pnpm build`);
	}
}

/** Time of its last change. 0: there is no file */
function newestFile(folder: string): number {
	if (!existsSync(folder)) return 0;
	const files = readdirSync(folder, { recursive: true, encoding: "utf8" }).map((file) => path.join(folder, file));
	return Math.max(0, ...files.map((file) => statSync(file).mtimeMs));
}

/** Runs a script of the fixtures that uses Vitest itself */
export async function runScript(
	name: string,
	env: RunOptions["env"] = {}
): Promise<Pick<VitestRun, "output" | "events">> {
	mkdirSync(TEMP, { recursive: true });
	const recordFile = path.join(TEMP, `${randomUUID()}.jsonl`);
	return repeatAfterCrash(async () => {
		const { output } = await runNode([path.join(FIXTURES, name)], { RECORD: recordFile, ...env });
		return { output, events: readRecords(recordFile).map(({ event }) => event) };
	});
}

const children = new Set<ChildProcess>();

/** Its limit ends with this process, and a child that hangs would stay */
function endWithTests(child: ChildProcess): void {
	if (children.size === 0) {
		process.on("exit", endChildren);
		process.on("SIGTERM", endChildrenAndProcess);
	}
	children.add(child);
	child.once("close", () => {
		children.delete(child);
		if (children.size > 0) return;
		process.off("exit", endChildren);
		process.off("SIGTERM", endChildrenAndProcess);
	});
}

function endChildren(): void {
	for (const child of children) child.kill("SIGKILL");
}

function endChildrenAndProcess(signal: NodeJS.Signals): void {
	endChildren();
	process.off(signal, endChildrenAndProcess);
	process.kill(process.pid, signal);
}

/** Fails when a signal has ended the process, or when it takes too long */
export async function runNode(
	args: string[],
	env: Record<string, string | undefined> = {},
	{ limit = RUN_LIMIT, cwd = FIXTURES }: { limit?: number; cwd?: string } = {}
): Promise<Pick<VitestRun, "exitCode" | "output">> {
	const child = spawn(process.execPath, args, {
		cwd,
		env: { ...cleanEnv(), ...COVERAGE, NO_COLOR: "1", ...env },
		timeout: limit,
		// The command takes the first SIGTERM as a wish
		killSignal: "SIGKILL",
	});
	endWithTests(child);
	let output = "";
	for (const stream of [child.stdout, child.stderr]) {
		stream.setEncoding("utf8").on("data", (text: string) => {
			output += text;
		});
	}
	const exitCode = await new Promise<number | null>((resolve, reject) => {
		child.once("error", reject).once("close", (code, signal) => {
			if (child.killed) reject(new Error(`The process did not end within ${limit} ms:\n${output}`));
			else if (signal && !NATIVE_CRASH.test(output))
				reject(new Error(`The process was ended by ${signal}:\n${output}`));
			else resolve(code);
		});
	});
	return { exitCode, output };
}

/** Lines that record() of the fixtures has written */
export function readRecords(file: string, { keep = false } = {}): Array<{ event: string; pid: number }> {
	if (!existsSync(file)) return [];
	const text = readFileSync(file, "utf8");
	if (!keep) rmSync(file);
	// The process may still write its last line
	const lines = (keep ? text.slice(0, text.lastIndexOf("\n") + 1) : text).trim().split("\n");
	return lines.filter((line) => line !== "").map((line) => JSON.parse(line));
}

/** The first line of the user in an error */
export function firstPlace(error: string): string | undefined {
	return /^ {4}at .*?([\w-]+\.(?:test\.)?ts:\d+):\d+\)?$/m.exec(error)?.[1];
}

/** Number of the first line of a fixture that contains the text */
export function lineOf(file: string, text: string): number {
	return (
		readFileSync(path.join(FIXTURES, file), "utf8")
			.split("\n")
			.findIndex((line) => line.includes(text)) + 1
	);
}
