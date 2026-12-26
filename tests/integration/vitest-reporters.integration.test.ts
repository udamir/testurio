/**
 * Reporters of testurio in the main process: one object for all files.
 */

import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readable } from "../helpers/readable";
import { type ReportedRun, runReported } from "../helpers/reported";
import { lineOf, runVitest, TEMP } from "../helpers/run-vitest";

const FILES = ["good", "start", "stop"].map((name) => `reports/${name}-work.test.ts`);

/** Every file of a folder with Allure results, without ids, times and the test file, which only TesturioReporter knows */
function readAllure(folder: string): string[] {
	const names = readdirSync(folder);
	const titles = new Map<string, string>();
	const withoutFile = (name: unknown) => String(name).replace(/^\S+\.test\.ts: /, "");
	const clean = (value: unknown, key = ""): unknown => {
		if (key === "start" || key === "stop") return "time";
		if (["uuid", "historyId", "testCaseId"].includes(key)) return "id";
		if (key === "fullName") return withoutFile(value);
		if (typeof value === "string") {
			if (key === "source") return clean(readFileSync(path.join(folder, value), "utf8"));
			// Frames inside of testurio: another caller
			if (key === "trace")
				return value
					.split("\n")
					.filter((line) => !/^\s+at (?!.*work\.ts)/.test(line))
					.join("\n");
			return value.replace(/\w{3}, \d\d \w{3} \d{4} [\d:]+ GMT/g, "date").replace(/127\.0\.0\.1:\d+/g, "address");
		}
		if (Array.isArray(value)) {
			return key === "children" ? value.map((id) => titles.get(id)).sort() : value.map((one) => clean(one));
		}
		if (typeof value !== "object" || value === null) return value;
		return Object.fromEntries(Object.entries(value).map(([name, one]) => [name, clean(one, name)]));
	};
	const read = (end: string) =>
		names.filter((name) => name.endsWith(end)).map((name) => JSON.parse(readFileSync(path.join(folder, name), "utf8")));
	const results = read("-result.json");
	for (const { uuid, fullName } of results) titles.set(uuid, withoutFile(fullName));
	return [...results, ...read("-container.json")].map((one) => JSON.stringify(clean(one), null, 2)).sort();
}

describe("Reporters of testurio", { timeout: 120_000 }, () => {
	describe("Allure for three files, all at the same time", () => {
		const [now, before] = [randomUUID(), randomUUID()].map((name) => path.join(TEMP, name));
		beforeAll(async () => {
			const runs = await Promise.all([
				runReported(FILES, { env: { ALLURE_DIR: now } }),
				runVitest(["reports/old-way"], { env: { ALLURE_OLD: before } }),
			]);
			for (const { tests, output } of runs) expect(tests.size, output).toBeGreaterThan(0);
		}, 60_000);
		afterAll(() => {
			for (const folder of [now, before]) rmSync(folder, { recursive: true, force: true });
		});

		it("T-50: writes the files that a reporter in the tests writes", () => {
			const files = readAllure(now);
			expect(files).toHaveLength(16);
			expect(files).toEqual(readAllure(before));
			const text = files.join("\n");
			// Payloads, a failed start and a failed stop
			expect(text).toMatch(/password\\*": \\*"\*{3}/);
			expect(text).toContain("port is busy");
			expect(text).toContain("still in use");
			expect(readable(text)).not.toContain("s3cret");
			// F5: what toJSON() gives, not the fields of the class
			expect(text).toContain("10.5 EUR");
			// The other values of the body were sent, and are shown with their content
			expect(text).toContain("refused: password=***");
			expect(text).not.toContain("ERR_ENCODE");
		});
	});

	it("T-43: secrets are hidden in Map, Set and Error too, for own reporters and with `verbose`", async () => {
		const run = await runReported([FILES[0]], { env: { NEEDS_PAYLOADS: "1", VERBOSE: "1" } });
		const seen = run.of("onStepComplete").map((step) => step.seen);
		for (const text of [seen.join("\n"), run.output]) {
			expect(text).toMatch(/Map/);
			expect(text).toContain("refused: password=***");
			expect(text).toContain("10.5 EUR");
			expect(readable(text)).not.toContain("s3cret");
		}
	});

	describe("Identity in Allure", () => {
		const folder = path.join(TEMP, randomUUID());
		afterAll(() => rmSync(folder, { recursive: true, force: true }));
		const results = async (name: string, config?: string) => {
			const env = { ALLURE_DIR: path.join(folder, name), FAIL: "a" };
			await runReported(["reports/same-names", "--retry=1"], { env, config });
			return readdirSync(env.ALLURE_DIR)
				.filter((file) => file.endsWith("-result.json"))
				.map((file) => JSON.parse(readFileSync(path.join(env.ALLURE_DIR, file), "utf8")))
				.map(({ fullName, status, historyId, testCaseId }) => ({ fullName, status, historyId, testCaseId }))
				.sort((one, two) => (one.fullName < two.fullName ? -1 : 1));
		};

		it("T-115: equal names in two files are two tests, with the same ids in every run", async () => {
			const [first, second] = [await results("first"), await results("second")];
			expect(first.map(({ fullName, status }) => `${fullName} ${status}`)).toEqual([
				"reports/same-names/a.test.ts: Users: Get user failed",
				"reports/same-names/a.test.ts: Users: Second try passed",
				"reports/same-names/b.test.ts: Users: Get user passed",
				"reports/same-names/b.test.ts: Users: Second try passed",
			]);
			for (const id of ["historyId", "testCaseId"] as const) {
				expect(new Set(first.map((result) => result[id])).size).toBe(4);
			}
			expect(second).toEqual(first);
		});

		/** Of the files whose name starts with "same-" and a word */
		const runOf =
			(word: string, env = {}) =>
			async (name: string, ...options: string[]) => {
				const ALLURE_DIR = path.join(folder, name);
				const { output } = await runReported([...options], { env: { ALLURE_DIR, ...env } });
				expect(output).toContain("Test Files");
				return readdirSync(ALLURE_DIR)
					.filter((file) => file.endsWith("-result.json"))
					.map((file) => JSON.parse(readFileSync(path.join(ALLURE_DIR, file), "utf8")))
					.map(({ fullName, status, historyId }) => ({ fullName: fullName.replace("reports/", ""), status, historyId }))
					.filter(({ fullName }) => fullName.startsWith(`same-${word}`))
					.sort((one, two) => (`${one.fullName} ${one.status}` < `${two.fullName} ${two.status}` ? -1 : 1));
			};

		it("T-123: equal names in one scenario are told apart by their groups, then by their place", async () => {
			const file = "reports/same-groups";
			const run = runOf("groups");
			const all = await run("groups", file);
			expect(
				all.map(({ fullName, status }) => `${fullName.replace("same-groups.test.ts: Users: ", "")} ${status}`)
			).toEqual([
				"Admin > Get user failed",
				"Get user passed",
				"Guest > Get user passed",
				"Outer > Inner > Pay failed",
				"Outer > Inner > Pay passed",
			]);
			expect(new Set(all.map(({ historyId }) => historyId)).size).toBe(5);

			// Now the first of the equal ones ends last
			expect(await runOf("groups", { CONCURRENT: "1" })("groups-2", file)).toEqual(all);
			const more = await runOf("groups", { MORE: "1" })("groups-more", file);
			expect(more.filter(({ fullName }) => !fullName.includes("New"))).toEqual(all);
			for (const seed of [1, 2, 3]) {
				const options = ["--sequence.shuffle.tests", `--sequence.seed=${seed}`];
				expect(await run(`groups-seed-${seed}`, file, ...options)).toEqual(all);
			}
			expect(await run("groups-guest", file, "-t", "Guest")).toEqual([all[2]]);
			// The second one alone
			const line = lineOf(`${file}.test.ts`, 's.work("second")');
			expect(await run("groups-line", `${file}.test.ts:${line}`)).toEqual([all[4]]);
		});

		it("T-121: equal titles in one file are two tests, with the same ids also behind a filter", async () => {
			const run = runOf("titles");
			const all = await run("titles", "reports/same-titles");
			expect(all.map(({ fullName, status }) => `${fullName} ${status}`)).toEqual([
				"same-titles.test.ts#2: Shop: Order passed",
				"same-titles.test.ts#2: Twice: Pay passed",
				"same-titles.test.ts#2: Twice: Pay v2 passed",
				"same-titles.test.ts: Shop: Order failed",
				"same-titles.test.ts: Twice: Pay failed",
				"same-titles.test.ts: Twice: Pay v1 passed",
				"same-titles.test.ts: v1 > Users: Get user failed",
				"same-titles.test.ts: v2 > Users: Get user passed",
			]);
			expect(new Set(all.map(({ historyId }) => historyId)).size).toBe(8);

			// Only scenarios with the number 2, and their first namesakes do not run
			const [shop, second] = [
				await run("shop", "reports/same-titles", "-t", "Shop v2"),
				await run("v2", "-t", "Pay v2"),
			];
			expect(shop).toEqual([all[0]]);
			expect(second).toEqual([all[2]]);
			const others = ["reports/same-names", "reports/same-titles", "--sequence.shuffle", "--no-file-parallelism"];
			expect(await run("others", ...others)).toEqual(all);
		});

		it("T-115: the same file in two projects is two tests", async () => {
			const all = await results("projects", "reports/two-projects.config.ts");
			expect(all.map(({ fullName }) => fullName.replace(/: Users: .*/, ""))).toEqual(
				["one: a", "one: a", "one: b", "one: b", "two: a", "two: a", "two: b", "two: b"].map((name) =>
					name.replace(/: (.)/, ": reports/same-names/$1.test.ts")
				)
			);
			expect(new Set(all.map(({ historyId }) => historyId)).size).toBe(8);
		});
	});

	describe("Order of the events", () => {
		let run: ReportedRun;
		beforeAll(async () => {
			run = await runReported(FILES, { env: { WITH_FAILING: "1" } });
		}, 60_000);

		it("T-51: of a scenario", () => {
			expect(run.story("Work good")).toEqual([
				"onStart Work good",
				"onTestCaseStart passes",
				"onTestCaseComplete passes passed",
				"onTestCaseStart fails",
				"onTestCaseComplete fails failed",
				"onTestCaseStart breaks",
				"onTestCaseComplete breaks broken",
				"onTestCaseStart passes",
				"onTestCaseComplete passes passed",
				"onComplete Work good",
			]);
			const [, failed, broken] = run.of("onTestCaseComplete").filter(({ scenario }) => scenario?.name === "Work good");
			expect(failed.failure).toEqual({ label: "ExpectAssertionError", step: 4, isError: true });
			expect(broken.failure).toMatchObject({ label: "TesturioError", isError: true });
			expect(run.of("onComplete").find(({ name }) => name === "Work good")).toMatchObject({
				passed: false,
				passedTests: 2,
				failedTests: 2,
			});
		});

		it("T-51: of the steps of a test case, without those that did not run", () => {
			const broken = run.of("onTestCaseComplete").find(({ steps }) => steps.at(-1) === "5 skipped");
			const own = run.reported.filter(({ id }) => id === broken?.id).map(({ event }) => event);
			expect(own).toEqual([
				"onTestCaseStart",
				...Array(4).fill(["onStepStart", "onStepComplete"]).flat(),
				"onTestCaseComplete",
			]);
		});

		it("T-51: errors of a failed start come before the test cases, those of a stop after them", () => {
			const start = run.story("Work start");
			expect(start[1]).toMatch(
				/^onError TransportError Server "backend" could not start on 127\.0\.0\.1:0: port is busy/
			);
			expect(start.filter((line) => line.startsWith("onTestCaseComplete"))).toEqual([
				"onTestCaseComplete passes broken",
				"onTestCaseComplete fails broken",
				"onTestCaseComplete breaks broken",
				"onTestCaseComplete passes broken",
			]);
			const stop = run.story("Work stop");
			expect(stop.at(-2)).toMatch(/^onError TesturioError Server "backend" did not stop cleanly: still in use/);
			expect(stop.at(-1)).toBe("onComplete Work stop");
			expect(run.of("onComplete").find(({ name }) => name === "Work stop")).toMatchObject({
				passed: false,
				error: expect.stringContaining("still in use"),
			});
		});

		it("T-51: a reporter that fails or hangs gives a warning, and the others get everything", () => {
			expect(run.output).toContain('Reporter "failing" failed in onTestCaseStart(): no disk.');
			expect(run.output).toContain('Reporter "hanging" failed in onStart(): no answer within 10000 ms.');
			expect(run.of("onComplete")).toHaveLength(3);
			// Eight test cases ran with an unused mock, and the two reporters
			expect(run.output).toMatch(/^ {3}Warnings {2}10$/m);
		});
	});

	it("T-51: a test with tries has one result, a skipped one has none", async () => {
		const run = await runReported(["retry.test.ts", "only.test.ts", "--retry=2"]);
		const names = run.of("onTestCaseComplete").map(({ name, status }) => `${name} ${status}`);
		expect(names.filter((name) => name.startsWith("Third try"))).toEqual(["Third try passed"]);
		expect(names.filter((name) => name.startsWith("Never"))).toEqual(["Never failed"]);
		expect(names).not.toContain("Get user passed");
	});

	it("T-51: nothing is reported when no test of testurio runs", async () => {
		const run = await runReported(["basic.test.ts", "-t", "plain"]);
		expect(run.named("passed")).toEqual(["plain"]);
		expect(run.reported.filter(({ event }) => event !== "artifacts")).toEqual([]);
	});

	it("T-51: what only Vitest knows counts too", async () => {
		const run = await runReported(["reports/hooks", "misuse/async"]);
		const resultOf = (scenario: string) =>
			run.of("onTestCaseComplete").find((event) => event.scenario?.name === scenario);

		expect(resultOf("Hook of a test")).toMatchObject({
			status: "broken",
			error: "afterEach is broken",
			failure: { label: "Error", isError: true },
			steps: ["1 passed", "2 passed", "3 passed"],
		});
		expect(resultOf("Soft check")).toMatchObject({ status: "failed", failure: { label: "AssertionError" } });
		expect(run.story("Hook of the describe()").slice(-2)).toEqual([
			"onError Error afterAll is broken",
			"onComplete Hook of the describe()",
		]);
		expect(run.of("onComplete").find(({ name }) => name === "Hook of the describe()")).toMatchObject({
			passed: false,
			passedTests: 1,
			error: "afterAll is broken",
		});
		// Its test case was never run
		expect(
			run.of("onTestCaseComplete").filter(({ steps, status }) => status === "broken" && steps.length === 0)
		).not.toEqual([]);
	});

	it("T-116: a test during which the process ends is broken, and its scenario has not passed", async () => {
		const run = await runReported(["reports/crash"], { env: { CRASH: "test" } });
		const lost = "The process of the test file has ended before the scenario was over.";
		const during = "The process of the test file has ended during a test.";

		expect(run.exitCode).toBe(1);
		expect(run.story("Before").at(-1)).toBe("onComplete Before");
		expect(run.story("Crash")).toEqual([
			"onStart Crash",
			"onTestCaseStart First",
			"onTestCaseComplete First passed",
			"onTestCaseStart Second",
			"onTestCaseComplete Second broken",
			`onError Error ${during}`,
			"onComplete Crash",
		]);
		expect(run.of("onTestCaseComplete").at(-1)?.error).toBe(during);
		expect(run.story("Later")).toEqual(["onStart Later", `onError Error ${lost}`, "onComplete Later"]);
		expect(run.of("onComplete").map(({ name, passed }) => `${name} ${passed}`)).toEqual([
			"Before true",
			"Crash false",
			"Later false",
		]);
	});

	it("T-116: a scenario during whose stop the process ends has not passed", async () => {
		const run = await runReported(["reports/crash"], { env: { CRASH: "hook" } });
		const crashed = run.of("onComplete").find(({ name }) => name === "Crash");
		expect(crashed).toMatchObject({ passed: false, passedTests: 2, failedTests: 0 });
	});

	it("T-117: a failed hook of the user fails its scenario, wherever the hook stands", async () => {
		const run = await runReported(["reports/user-hooks"]);
		const errorsOf = (scenario: string) => run.story(scenario).filter((line) => line.startsWith("onError"));

		expect(run.story("Before all")).toEqual(["onStart Before all", "onError Error no data", "onComplete Before all"]);
		expect(errorsOf("Groups")).toEqual(["onError Error not cleaned", "onError Error no rows"]);
		expect(errorsOf("No text")).toEqual(["onError Error Error without a message"]);
		expect(errorsOf("Two errors")).toEqual([
			"onError Error in use",
			'onError TesturioError Server "two errors server" did not stop cleanly: still in use.',
		]);
		expect(run.story("Around > Inner")).toEqual([
			"onStart Around > Inner",
			"onError Error no server",
			"onComplete Around > Inner",
		]);
		expect(run.of("onComplete").map(({ name, passed }) => `${name} ${passed}`)).toEqual(
			["Before all", "Groups", "No text", "Two errors", "Around > Inner"].map((name) => `${name} false`)
		);
	});

	it("T-118: with `repeats` the failed try counts, and `fails` turns the result around", async () => {
		const run = await runReported(["reports/repeats"], { env: { VERBOSE: "1" } });
		const results = run.of("onTestCaseComplete");
		expect(results.map(({ name, status, steps }) => [name, status, steps.at(-1)].join(", "))).toEqual([
			"First fails, failed, 3 failed",
			"All pass, passed, 3 passed",
			"Fails, passed, 3 failed",
			"Passes, broken, 3 passed",
			"Passes in testurio, failed, 3 passed",
		]);
		expect(results[2].error).toBeUndefined();
		expect(results[2].failure).toBeUndefined();
	});

	it.each(["stack", "list", "parallel"])("T-120: components stop when a hook of the user fails (%s)", async (order) => {
		const run = await runVitest(["broken-hooks", `--sequence.hooks=${order}`], { env: { HOOK_FILE: "1" } });
		const of = (word: string) => run.only(word).map((event) => event.slice(word.length));
		expect(of("start").length).toBeGreaterThan(14);
		expect(of("stop").sort()).toEqual(of("start").sort());
	});

	it("T-120: the error of the user comes first, and the order of the hooks stays", async () => {
		const run = await runReported(["broken-hooks"]);
		const errorsOf = (name: string) =>
			run
				.story(`${name} > after`)
				.filter((line) => line.startsWith("onError"))
				.map((line) => (line.includes("still in use") ? "stop" : line.replace("onError Error ", "")));

		expect(errorsOf("beforeAll")).toEqual(["beforeAll is broken", "stop"]);
		expect(errorsOf("afterAll")).toEqual(["afterAll is broken", "stop"]);
		expect(errorsOf("both")).toEqual(["beforeAll is broken", "afterAll is broken", "stop"]);
		expect(errorsOf("aroundAll")).toEqual(["aroundAll is broken", "stop"]);
		expect(errorsOf("beforeEach")).toEqual(["stop"]);
		const textOf = (scenario: string) => run.of("onComplete").find(({ name }) => name === scenario)?.error;
		expect(textOf("afterAll > after")).toMatch(/^afterAll is broken\n.*still in use/);
		// The first one is why the others may have happened
		expect(textOf("no start")).toMatch(/port is busy[\s\S]*\nafterAll is broken$/);
		const failed = run
			.of("onTestCaseComplete")
			.filter(({ status, scenario }) => status !== "passed" && scenario?.name !== "no start");
		expect(failed.map(({ error }) => error)).toEqual([
			...Array(2).fill("beforeEach is broken"),
			...Array(2).fill("afterEach is broken"),
		]);
		expect(run.output).toMatch(/afterAll is broken[\s\S]*Server "afterAll-after server" did not stop cleanly/);
		expect(run.only("order", "stop").slice(-3)).toEqual(["order first", "stop order", "order last"]);
	});
});
