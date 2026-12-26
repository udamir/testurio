/**
 * T-66: mistakes in the section `run` and in the flags of `testurio run`.
 */

import { checkFlags, checkRunConfig, type RunConfig, type RunFlagValues } from "@testurio/cli/config/run-schema";
import { describe, expect, it } from "vitest";

class AllureReporter {
	name = "allure";
}

const issuesOf = (run: unknown, extension = ".ts") => checkRunConfig({ run }, extension).issues;

describe("T-66: the section `run`", () => {
	const isVitest = "this is an option of Vitest, set it in vitest.config.ts";

	it.each<[object, string]>([
		[{ paralel: true }, 'run.paralel: unknown option, did you mean "parallel"?'],
		[{ colour: true }, "run.colour: unknown option"],
		[{ retry: 2 }, `run.retry: ${isVitest}`],
		[{ coverage: {} }, `run.coverage: ${isVitest}`],
		[{ setupFiles: [] }, `run.setupFiles: ${isVitest}`],
		[{ parallel: "yes" }, 'run.parallel: expected true or false, received "yes"'],
		[{ timeout: -1 }, "run.timeout: expected a number of milliseconds, 0 or more, received -1"],
		[{ timeout: "5s" }, 'run.timeout: expected a number of milliseconds, 0 or more, received "5s"'],
		[{ maxWorkers: 4 }, "run.maxWorkers: needs parallel: true"],
		[{ parallel: false, maxWorkers: 4 }, "run.maxWorkers: needs parallel: true"],
		...["many", "0%", "%", "4"].map((workers): [object, string] => [
			{ parallel: true, maxWorkers: workers },
			`run.maxWorkers: expected a number from 1 or a text like "50%", received "${workers}"`,
		]),
		[{ parallel: true, maxWorkers: 0 }, 'run.maxWorkers: expected a number from 1 or a text like "50%", received 0'],
		[{ include: "tests" }, 'run.include: expected a list of file patterns, received "tests"'],
		[{ exclude: [1] }, "run.exclude[0]: expected a text, received 1"],
		[{ view: "on" }, 'run.view: expected "auto", "live" or "plain", received "on"'],
		[{ view: true }, 'run.view: expected "auto", "live" or "plain", received true'],
		[{ verbose: 1 }, "run.verbose: expected true or false, received 1"],
		[
			{ reporters: ["allure"] },
			'run.reporters[0]: expected a reporter object, received "allure". Fix: new AllureReporter()',
		],
		[{ reporters: ["other"] }, 'run.reporters[0]: expected a reporter object, received "other"'],
		[
			{ reporters: [new AllureReporter(), "junit"] },
			'run.reporters[1]: "junit" is a reporter of Vitest. Fix: --reporter junit, or reporters in vitest.config.ts',
		],
		[
			{ reporters: [AllureReporter] },
			"run.reporters[0]: expected a reporter object, received a function. Fix: create the reporter with new.",
		],
		[{ reporters: "allure" }, 'run.reporters: expected a list of reporters of testurio, received "allure"'],
	])("%j", (run, text) => {
		expect(issuesOf(run)).toEqual([text]);
	});

	it("reporters in a file without code", () => {
		const text = "run.reporters: reporter objects need a config file in TypeScript or JavaScript";
		for (const extension of [".json", ".yaml", ".yml"]) expect(issuesOf({ reporters: [] }, extension)).toEqual([text]);
		for (const extension of [".js", ".mjs", ".cjs", ""]) expect(issuesOf({ reporters: [] }, extension)).toEqual([]);
	});

	it("names all mistakes, and those beside the section", () => {
		const { issues } = checkRunConfig({ run: { retry: 1, timeout: -1 }, generat: {}, generate: 5 }, ".ts");
		expect(issues).toHaveLength(3);
		expect(issues[0]).toBe('config: Unrecognized key: "generat"');
		expect(checkRunConfig([], ".ts").issues).toEqual(["config: expected an object, received []"]);
		expect(issuesOf([])).toEqual(["run: expected an object, received []"]);
	});

	it("gives the values as they are", () => {
		const reporters = [new AllureReporter()];
		const run: RunConfig = {
			...{ include: ["a"], parallel: true, maxWorkers: "50%", timeout: 0, verbose: true, view: "live", reporters },
		};
		const { config, issues } = checkRunConfig({ run }, ".ts");
		expect(issues).toEqual([]);
		expect(config).toEqual(run);
		// The object itself, it has methods
		expect(config?.reporters?.[0]).toBe(reporters[0]);
		expect(checkRunConfig({}, ".ts")).toEqual({ config: {}, issues: [] });
	});
});

describe("T-66: the flags", () => {
	it.each<[RunFlagValues, string]>([
		[{ maxWorkers: "2" }, "--max-workers: needs --parallel"],
		[
			{ parallel: true, maxWorkers: "many" },
			'--max-workers: expected a number from 1 or a text like "50%", received "many"',
		],
		[{ parallel: true, maxWorkers: "0" }, '--max-workers: expected a number from 1 or a text like "50%", received 0'],
		[{ timeout: "-1" }, "--timeout: expected a number of milliseconds, 0 or more, received -1"],
		[{ timeout: "" }, '--timeout: expected a number of milliseconds, 0 or more, received ""'],
		[{ retry: "1.5" }, "--retry: expected a whole number, 0 or more, received 1.5"],
		[{ bail: "x" }, '--bail: expected a whole number, 0 or more, received "x"'],
		[{ view: "on" }, '--view: expected "auto", "live" or "plain", received "on"'],
		[{ view: "" }, '--view: expected "auto", "live" or "plain", received ""'],
	])("T-66, T-109: %j", (values, message) => {
		expect(() => checkFlags(values, {})).toThrow(
			expect.objectContaining({ name: "CliError", code: "CLI_RUN", message })
		);
	});

	it("reads the numbers and leaves the others", () => {
		const values = {
			parallel: true,
			maxWorkers: "50%",
			timeout: "0",
			retry: "2",
			bail: "1",
			shard: "1/2",
			view: "plain",
		};
		expect(checkFlags(values, {})).toEqual({ ...values, timeout: 0, retry: 2, bail: 1 });
	});

	it("--max-workers with `parallel` of the config", () => {
		expect(checkFlags({ maxWorkers: "3" }, { parallel: true }).maxWorkers).toBe(3);
		expect(() => checkFlags({ maxWorkers: "3", parallel: false }, { parallel: true })).toThrow("needs --parallel");
	});
});
