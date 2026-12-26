/**
 * What an editor needs: it finds the tests in the source text, before they run, and runs them by name or line.
 */

import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { version } from "vitest/node";
import { cleanEnv, FIXTURES, isNativeCrash, TEMP } from "../helpers/run-vitest";

interface Entry {
	type: "suite" | "test";
	name: string;
	mode: string;
	line?: number;
	column?: number;
}

interface Result {
	/** From the source text */
	source: Entry[];
	/** After a run */
	run: Entry[];
	/** Each entry that is not skipped, run alone */
	clicks: Array<{ type: string; name: string; byName: Ran[]; byLine: Ran[] }>;
}

interface Ran {
	name: string;
	state: string;
}

/** @param how - "tree", "clicks" to run each entry too, or "no-location" */
function open(file: string, how: "tree" | "clicks" | "no-location" = "tree"): Result {
	mkdirSync(TEMP, { recursive: true });
	const output = path.join(TEMP, `${randomUUID()}.json`);
	const child = spawnSync(process.execPath, [path.join(FIXTURES, "editor-runs.mts"), output, how, file], {
		cwd: FIXTURES,
		env: { ...cleanEnv(), NO_COLOR: "1" },
		encoding: "utf8",
	});
	if (isNativeCrash(child.stderr)) return open(file, how);
	expect(child.status, child.stderr).toBe(0);
	const { results, errors }: { results: Result[]; errors: string[] } = JSON.parse(readFileSync(output, "utf8"));
	rmSync(output);
	expect(errors).toEqual([]);
	expect(results).toHaveLength(1);
	return results[0];
}

/** Without the column: Vitest gives `test.skip` another one in the source than in the run, also for its own tests */
const lines = (entries: Entry[]) => entries.map(({ type, name, mode, line }) => ({ type, name, mode, line }));
const places = (entries: Entry[]) =>
	entries.filter(({ type }) => type === "test").map(({ name, line, column }) => [name, line, column]);

/** Each entry ran what it stands for. `except` are tests that share a line. */
function checkClicks({ run, clicks }: Result, except: string[] = []): void {
	const tests = run.filter(({ type, mode }) => type === "test" && mode !== "skip").map(({ name }) => name);
	expect(clicks.length).toBeGreaterThanOrEqual(tests.length);
	for (const { type, name, byName, byLine } of clicks) {
		const own = type === "test" ? [name] : tests.filter((test) => test.startsWith(`${name} > `));
		const passed = own.map((test) => ({ name: test, state: "passed" }));
		expect(byName).toEqual(passed);
		if (type === "test" && !except.includes(name)) expect(byLine).toEqual(passed);
	}
}

describe("Editors", { timeout: 120_000 }, () => {
	it.each([
		...["editor/names.test.ts", "editor/kept.test.ts", "basic.test.ts", "sequence.test.ts"],
		...["plain.test.ts", "only.test.ts"],
	])("T-60: the tree of the source text is that of the run: %s", (file) => {
		const { source, run } = open(file);
		// Vitest 5.1.0 takes the object of scenarioTest({ ... }) for a test, 5.1.1 does not
		const tests = version === "5.1.0" ? source.filter(({ name }) => !/(^| > )\{/.test(name)) : source;
		// Vitest itself writes \" for a quote in the names that it reads from the source text
		const names = tests.map((entry) => ({ ...entry, name: entry.name.replaceAll('\\"', '"') }));
		expect(lines(names)).toEqual(lines(run));
	});

	it.each(["editor/names.test.ts", "editor/kept.test.ts"])("T-61, T-62: each entry runs alone: %s", (file) => {
		checkClicks(open(file, "clicks"));
	});

	it("T-59: a config in a variable gives one entry that is no test", () => {
		const { source, run } = open("editor/variable.test.ts");
		const extra = source.filter(({ name }) => !run.some((entry) => entry.name === name));
		expect(extra.map(({ name }) => name)).toEqual(["Users > config"]);
	});

	it.each([
		[
			"editor/existing-file.test.ts",
			[
				["Get user", 6, 17],
				["Create user", 7, 20],
			],
		],
		[
			"editor/existing-describe.test.ts",
			[
				["Users > Get user", 8, 18],
				["Users > Create user", 9, 21],
			],
		],
	])("T-83: existing test cases keep the line of testCase(): %s", (file, expected) => {
		const result = open(file, "clicks");
		expect(places(result.source)).toEqual(expected);
		expect(places(result.run)).toEqual(expected);
		checkClicks(result);
	});

	it("T-83: test cases outside of the describe(), in two scenarios, and of another file", () => {
		const result = open("editor/existing-outside.test.ts", "clicks");
		const list = "Users > Get user -> Create user";
		expect(places(result.run)).toEqual([
			[`${list} > Get user`, 8, 17],
			[`${list} > Create user`, 9, 20],
			["Again > Get user", 8, 17],
			// The line of scenarioTests()
			["Of another file > Search", 18, 2],
		]);
		const shared = [`${list} > Get user`, "Again > Get user"];
		checkClicks(result, shared);
		// Its line runs it in both scenarios
		for (const { name, byLine } of result.clicks) {
			if (shared.includes(name)) expect(byLine.map((ran) => ran.name)).toEqual(shared);
		}
	});

	it("T-83: adds no line when Vitest has none", () => {
		const { run } = open("editor/existing-outside.test.ts", "no-location");
		expect(run.length).toBeGreaterThan(0);
		for (const { line } of run) expect(line).toBeUndefined();
	});
});
