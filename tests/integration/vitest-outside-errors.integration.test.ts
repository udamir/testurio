/**
 * Errors that belong to no scenario or to none of its tests, in the reporters of testurio: a run that is red in
 * Vitest is red there too.
 */

import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readable } from "../helpers/readable";
import { type ReportedRun, runReported } from "../helpers/reported";
import { TEMP } from "../helpers/run-vitest";

const FOLDER = "reports/outside/";
const fileOf = (name: string) => `${FOLDER}${name}.test.ts`;
const NO_FILE = "Errors without a test file";

/** Runs without test cases that failed: name and errors, by name */
function outside(run: ReportedRun): Array<[string, ...string[]]> {
	return run
		.of("onComplete")
		.filter(({ passed, passedTests, failedTests }) => !passed && passedTests === 0 && failedTests === 0)
		.map(({ id, name }): [string, ...string[]] => {
			const events = run.reported.filter((event) => event.id === id);
			expect(events.at(0)?.event).toBe("onStart");
			expect(events.at(-1)?.event).toBe("onComplete");
			return [name, ...events.filter(({ event }) => event === "onError").map(({ message = "" }) => message)];
		})
		.sort(([one], [two]) => (one < two ? -1 : 1));
}

const resultsOf = (run: ReportedRun) =>
	run
		.of("onTestCaseComplete")
		.map(({ name, status, scenario }) => `${scenario?.name}: ${name} ${status}`)
		.sort();

describe("Errors outside of the scenarios", { timeout: 120_000 }, () => {
	const folders: string[] = [];
	const newFolder = () => {
		const folder = path.join(TEMP, randomUUID());
		mkdirSync(folder, { recursive: true });
		folders.push(folder);
		return folder;
	};
	afterEach(() => {
		for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
	});

	const readAllure = (folder: string) =>
		readdirSync(folder)
			.filter((file) => file.endsWith("-result.json"))
			.map((file) => JSON.parse(readFileSync(path.join(folder, file), "utf8")))
			.sort((one, two) => (one.fullName < two.fullName ? -1 : 1));

	it("T-150: tells each one once, with its file and its cause, and the other results stay", async () => {
		const run = await runReported([FOLDER], { env: { OUTSIDE: "load,declare,reject,throw,hook" } });

		expect(run.exitCode).toBe(1);
		expect(outside(run)).toEqual([
			[fileOf("declare"), "wrong option"],
			[fileOf("hooks"), "file not cleaned", "not cleaned"],
			[fileOf("late"), "Unhandled Rejection: nobody waits", "Uncaught Exception: thrown later"],
			[fileOf("load"), "no config\n  Caused by: refused, password=***"],
		]);
		for (const name of ["declare", "hooks", "late", "load"]) {
			const start = run.of("onStart").find((event) => event.name === fileOf(name));
			expect(start).toMatchObject({ id: fileOf(name), file: fileOf(name) });
		}
		expect(resultsOf(run)).toEqual([
			"Around > Inner: Passes passed",
			"Late: After passed",
			"Late: Before passed",
			"Late: Leaves passed",
			"Whole file: Passes passed",
			"Whole file: Wrong > Passes too passed",
		]);
		// As the last ones, when all scenarios are over
		expect(
			run
				.of("onStart")
				.slice(-4)
				.every(({ name }) => name.startsWith(FOLDER))
		).toBe(true);
	});

	it("T-150: tells nothing when nothing fails", async () => {
		const run = await runReported([FOLDER]);
		expect(run.exitCode).toBe(0);
		expect(run.of("onError")).toEqual([]);
		expect(run.of("onStart").map(({ name }) => name)).not.toContainEqual(expect.stringContaining(FOLDER));
	});

	it("T-150: a scenario that has told an error is not followed by its file", async () => {
		const run = await runReported([FOLDER, "reports/user-hooks"], { env: { OUTSIDE: "whole-file" } });
		const texts = run.of("onError").map(({ message }) => message);
		expect(texts.filter((text) => text === "wrong group")).toHaveLength(1);
		expect(texts.filter((text) => text === "no server")).toHaveLength(1);
		expect(outside(run).map(([name]) => name)).toEqual(["Around > Inner", "Before all", "Whole file"]);
	});

	it("T-150: without the colours of a syntax error", async () => {
		const run = await runReported([fileOf("load")], { env: { OUTSIDE: "color" } });
		expect(outside(run)).toEqual([[fileOf("load"), "[PARSE_ERROR] Unexpected token"]]);
	});

	it("T-151: the same error in each try counts once", async () => {
		const run = await runReported([fileOf("late"), "--retry=2"], { env: { OUTSIDE: "reject,throw,retry" } });
		expect(run.exitCode).toBe(1);
		expect(resultsOf(run)).toEqual(["Late: After passed", "Late: Before passed", "Late: Leaves passed"]);
		expect(outside(run)).toEqual([
			[fileOf("late"), "Unhandled Rejection: nobody waits", "Uncaught Exception: thrown later"],
		]);
	});

	it("T-152: with two projects each file has its project, as far as Vitest knows it", async () => {
		const env = { OUTSIDE: "load,reject" };
		const config = "reports/two-projects.config.ts";
		const run = await runReported([fileOf("load"), fileOf("late")], { env, config });
		const loadError = "no config\n  Caused by: refused, password=***";
		expect(outside(run)).toEqual([
			[`one: ${fileOf("load")}`, loadError],
			[fileOf("late"), "Unhandled Rejection: nobody waits"],
			[`two: ${fileOf("load")}`, loadError],
		]);

		const one = await runReported([fileOf("late"), "--project=one"], { env, config });
		expect(outside(one)).toEqual([[`one: ${fileOf("late")}`, "Unhandled Rejection: nobody waits"]]);
	});

	it("T-153: errors without a test file", async () => {
		const text = await runReported([fileOf("late")], { env: { OUTSIDE: "text" } });
		expect(outside(text)).toEqual([[NO_FILE, "Unhandled Rejection: only a text"]]);
		expect(text.of("onStart").at(-1)?.file).toBeUndefined();

		const setup = await runReported([fileOf("late")], { env: { FAIL: "1" }, config: "live/setup.config.ts" });
		expect(setup.exitCode).toBe(1);
		expect(outside(setup)).toEqual([[NO_FILE, "Unhandled Error: the setup has failed"]]);
	});

	it("T-154: a process that ends while its file loads", async () => {
		const exit = await runReported([fileOf("load")], { env: { OUTSIDE: "exit" } });
		expect(outside(exit)).toEqual([
			[fileOf("load"), expect.stringContaining('process.exit unexpectedly called with "3"')],
		]);

		const killed = await runReported([fileOf("load"), fileOf("late")], { env: { OUTSIDE: "kill" } });
		expect(killed.exitCode).toBe(1);
		// Windows has no signals: there the process ends with code 1
		expect(outside(killed)).toEqual([
			[
				fileOf("load"),
				expect.stringMatching(/^Unhandled Error: .*Worker .*\n {2}Caused by: .*(signal SIGKILL|exit code 1 )/),
			],
		]);
		expect(resultsOf(killed)).toHaveLength(3);
	});

	it("T-154: the end of a process that its scenarios have told is not told again", async () => {
		const run = await runReported(["reports/crash"], { env: { CRASH: "test" } });
		expect(outside(run).map(([name]) => name)).toEqual(["Later"]);
	});

	it("T-155: nothing that the user told Vitest to ignore", async () => {
		const run = await runReported([fileOf("late"), "--dangerouslyIgnoreUnhandledErrors"], {
			env: { OUTSIDE: "reject" },
		});
		expect(run.exitCode).toBe(0);
		expect(outside(run)).toEqual([]);
	});

	it("T-156: merged shards have the errors of all", async () => {
		const blobs = newFolder();
		for (const shard of [1, 2]) {
			const file = path.join(blobs, `${shard}.json`);
			const args = [FOLDER, `--shard=${shard}/2`, "--reporter=blob", `--outputFile.blob=${file}`];
			await runReported(args, { env: { OUTSIDE: "load,declare,reject" } });
		}
		const ALLURE_DIR = newFolder();
		const merged = await runReported([`--merge-reports=${blobs}`], { env: { ALLURE_DIR } });
		expect(merged.exitCode).toBe(1);
		expect(outside(merged)).toEqual([
			[fileOf("declare"), "wrong option"],
			[fileOf("late"), "Unhandled Rejection: nobody waits"],
			[fileOf("load"), "no config\n  Caused by: refused, password=***"],
		]);
		expect(resultsOf(merged)).toHaveLength(6);
		expect(readAllure(ALLURE_DIR).filter(({ status }) => status === "broken")).toHaveLength(3);
	});

	it("T-156: a merged shard whose process has ended", async () => {
		const blobs = newFolder();
		const args = [fileOf("load"), "--reporter=blob", `--outputFile.blob=${path.join(blobs, "1.json")}`];
		await runReported(args, { env: { OUTSIDE: "kill" } });
		const merged = await runReported([`--merge-reports=${blobs}`]);
		expect(outside(merged)).toEqual([
			[fileOf("load"), "The process of the test file has ended before its tests were over."],
		]);
	});

	it("T-156: files that --bail did not start are no errors in the merged run", async () => {
		const [blobs, bailed] = [newFolder(), newFolder()];
		const blob = (folder: string, name: string) => ["--reporter=blob", `--outputFile.blob=${path.join(folder, name)}`];
		const args = ["reports/red-runs", FOLDER, "--bail=1", "--no-file-parallelism"];
		const run = await runReported([...args, ...blob(bailed, "bail.json")], { config: "reports/red-first.config.ts" });
		cpSync(bailed, blobs, { recursive: true });
		await runReported([fileOf("load"), ...blob(blobs, "killed.json")], { env: { OUTSIDE: "kill" } });

		const names = (one: ReportedRun) => one.of("onComplete").map(({ name }) => name);
		expect(names(run)).not.toContain("Loaded");
		const alone = await runReported([`--merge-reports=${bailed}`]);
		expect(alone.exitCode).toBe(1);
		expect(names(alone).sort()).toEqual(names(run).sort());

		// Of the same file one shard did not start it, and in the other its process has ended
		const ALLURE_DIR = newFolder();
		const merged = await runReported([`--merge-reports=${blobs}`], { env: { ALLURE_DIR } });
		const text = "The process of the test file has ended before its tests were over.";
		expect(names(merged).sort()).toEqual([...names(run), fileOf("load")].sort());
		expect(outside(merged)).toContainEqual([fileOf("load"), text]);
		const lost = readAllure(ALLURE_DIR).filter(({ statusDetails }) => statusDetails?.message === text);
		expect(lost.map(({ fullName, status }) => [fullName, status])).toEqual([[fileOf("load"), "broken"]]);
	});

	it("T-157: Allure has one broken result for each file, with the same id in every run", async () => {
		const results = [];
		for (let index = 0; index < 2; index++) {
			const ALLURE_DIR = newFolder();
			const run = await runReported([FOLDER], { env: { ALLURE_DIR, OUTSIDE: "load,declare,reject,throw" } });
			expect(run.exitCode).toBe(1);
			results.push(readAllure(ALLURE_DIR));
		}
		const [first, second] = results;
		const broken = first.filter(({ status }) => status === "broken");
		expect(broken.map(({ name, fullName }) => [name, fullName])).toEqual(
			["declare", "late", "load"].map((name) => [fileOf(name), fileOf(name)])
		);
		expect(broken.map(({ statusDetails }) => statusDetails.message)).toEqual([
			"wrong option",
			"Unhandled Rejection: nobody waits\nUncaught Exception: thrown later",
			"no config\n  Caused by: refused, password=***",
		]);
		expect(broken[0].statusDetails.trace).toMatch(/declare\.test\.ts:\d+/);
		expect(first.filter(({ status }) => status === "passed")).toHaveLength(6);
		expect(new Set(first.map(({ historyId }) => historyId)).size).toBe(9);
		expect(second.map(({ historyId }) => historyId)).toEqual(first.map(({ historyId }) => historyId));
		expect(readable(JSON.stringify(first))).not.toContain("s3cret");
	});

	it("T-157: Allure shows a scenario that did not run because of a hook", async () => {
		const ALLURE_DIR = newFolder();
		await runReported(["reports/user-hooks", "-t", "Before all"], { env: { ALLURE_DIR } });
		const results = readAllure(ALLURE_DIR);
		expect(results.map(({ fullName, status, statusDetails }) => [fullName, status, statusDetails.message])).toEqual([
			["reports/user-hooks.test.ts: Before all", "broken", "no data"],
		]);
	});

	describe("T-159: Allure has a red result for each cause of a red run, and one only", () => {
		/** Those that did not pass, by scenario: name and first line of the text */
		const redOf = (folder: string) => {
			const red: Record<string, string[]> = {};
			for (const { fullName, name, status, statusDetails } of readAllure(folder)) {
				if (status === "passed") continue;
				const scenario = fullName.replace(/^.*?\.test\.ts: /, "").replace(`: ${name}`, "");
				red[scenario] ??= [];
				red[scenario].push(`${name} ${status}: ${statusDetails.message.split("\n")[0]}`);
			}
			return red;
		};
		const run = async (args: string[], options: Parameters<typeof runReported>[1] = {}) => {
			const ALLURE_DIR = newFolder();
			const reported = await runReported(args, { ...options, env: { ...options.env, ALLURE_DIR } });
			return { reported, red: redOf(ALLURE_DIR), results: readAllure(ALLURE_DIR) };
		};
		const RED_RUNS = {
			"Step of stop()": [expect.stringMatching(/^Step of stop\(\) broken: .*clean is done/)],
			"Stop of a component": [
				expect.stringMatching(/^Stop of a component broken: .*"component server".*still in use, password=\*\*\*/),
			],
			"Stop of a kept component": [expect.stringMatching(/^Stop of a kept component broken: .*own is in use/)],
			"Test and stop": [
				expect.stringMatching(/^Fails failed: /),
				expect.stringMatching(/^Test and stop broken: .*in use as well/),
			],
			"Test only": [expect.stringMatching(/^Fails failed: /)],
			"init()": [
				expect.stringMatching(/^Does not run broken: .*no data/),
				expect.stringMatching(/^Does not run either broken: .*no data/),
			],
			"init() and stop": [
				expect.stringMatching(/^Does not run broken: .*prepare is done/),
				expect.stringMatching(/^init\(\) and stop broken: .*in use after init\(\)/),
			],
			"Warning of the scenario": [
				expect.stringMatching(/^Warning of the scenario broken: .*onRequest\("work"\) .*was never called/),
			],
			"Warning of a test": [expect.stringMatching(/^Is warned \w+: .*onRequest\("work"\) .*was never called/)],
			"before() and after()": [expect.stringMatching(/^Before failed: /), expect.stringMatching(/^After failed: /)],
		};
		const inAnyOrder = (red: Record<string, string[]>) =>
			Object.fromEntries(
				Object.entries(red).map(([name, texts]) => [name, expect.toSatisfy((all) => all.length === texts.length)])
			);

		it("in one run, with equal ids in the next", async () => {
			const [first, second] = [await run(["reports/red-runs"]), await run(["reports/red-runs"])];
			expect(first.reported.exitCode).toBe(1);
			expect(first.red).toEqual(inAnyOrder(RED_RUNS));
			for (const [name, texts] of Object.entries(RED_RUNS)) {
				expect(first.red[name]).toEqual(expect.arrayContaining(texts));
			}
			const ids = ({ results }: typeof first) => results.map(({ historyId }) => historyId);
			expect(ids(second)).toEqual(ids(first));
			expect(new Set(ids(first)).size).toBe(first.results.length);
			expect(readable(JSON.stringify(first.results))).not.toContain("s3cret");
			// One without the cause of its red test
			const { statusDetails } = first.results.find(({ name }) => name === "init() and stop");
			expect(statusDetails.message).not.toContain("prepare is done");
		});

		it("with retries and in merged shards", async () => {
			const blobs = newFolder();
			const blob = path.join(blobs, "1.json");
			await runReported(["reports/red-runs", "--retry=1", "--reporter=blob", `--outputFile.blob=${blob}`]);
			const { red } = await run([`--merge-reports=${blobs}`]);
			expect(red).toEqual(inAnyOrder(RED_RUNS));
		});

		it("for hooks of the user", async () => {
			const { red } = await run(["reports/user-hooks"]);
			expect(red).toEqual({
				"Around > Inner": ["Around > Inner broken: no server"],
				"Before all": ["Before all broken: no data"],
				Groups: ["Groups broken: not cleaned"],
				"No text": ["No text broken: Error without a message"],
				"Two errors": ["Two errors broken: in use"],
			});
		});

		it("for a component that is kept until the end of its file", async () => {
			const { red, reported } = await run(["kept/a.test.ts"], { env: { STOP_ERROR: "file" } });
			expect(reported.exitCode).toBe(1);
			expect(Object.values(red).flat()).toEqual([expect.stringMatching(/broken: .*still in use/)]);
		});

		it("for a process that ends: the test that ran, or else the scenario", async () => {
			const during = await run(["reports/crash"], { env: { CRASH: "test" } });
			expect(during.red).toEqual({
				Crash: ["Second broken: The process of the test file has ended during a test."],
				Later: ["Later broken: The process of the test file has ended before the scenario was over."],
			});
			const stopping = await run(["reports/crash"], { env: { CRASH: "hook" } });
			expect(Object.keys(stopping.red).sort()).toEqual(["Crash", "Later"]);
			expect(Object.values(stopping.red).flat()).toHaveLength(2);
		});
	});
});
