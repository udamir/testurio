/**
 * The section `run` of the config and the flags of `testurio run`: the same rules, with texts for the user.
 */

import type { TestReporter } from "testurio";
import { describeValue, isDuration, isObject, isSimilar } from "testurio/internal";
import { z } from "zod";
import { runError } from "../errors.js";
import { configSchema } from "./schema.js";

const VIEWS = ["auto", "live", "plain"] as const;
export type RunView = (typeof VIEWS)[number];

interface CommonRunConfig {
	/** Test files, from the folder where the command runs. Default: `include` of vitest.config.ts */
	include?: string[];
	/** Default: `exclude` of vitest.config.ts */
	exclude?: string[];
	/** Limit for one test case (ms), 0: none. Used for scenarios without `timeout`. Default: none */
	timeout?: number;
	/** Warnings fail the test. Default false */
	failOnWarnings?: boolean;
	/** Print the steps of all tests and the contents of messages. Default false */
	verbose?: boolean;
	/**
	 * What the terminal shows during the run. `"live"`: the running test cases with their steps. `"plain"`: only lines
	 * that stay. Default: `view` of a TesturioReporter in vitest.config.ts, then `"auto"`: live in a terminal, plain in CI
	 */
	view?: RunView;
	/** Reporters of testurio, one object for all files. Those of Vitest belong into vitest.config.ts */
	reporters?: ReadonlyArray<TestReporter & { prototype?: never }>;
}

interface SerialRunConfig extends CommonRunConfig {
	/** Run test files at the same time. Default: `fileParallelism` of vitest.config.ts, then false */
	parallel?: boolean;
	/** Needs `parallel: true` */
	maxWorkers?: undefined;
}

interface ParallelRunConfig extends CommonRunConfig {
	parallel: true;
	/** At most so many files at the same time: 4 or "50%" */
	maxWorkers?: number | `${number}%`;
}

/** The section `run`, for `testurio run` only: an editor and plain Vitest do not read it */
export type RunConfig = SerialRunConfig | ParallelRunConfig;

/** As commander reads them */
export interface RunFlagValues {
	testNamePattern?: string;
	parallel?: boolean;
	maxWorkers?: string;
	timeout?: string;
	retry?: string;
	bail?: string;
	shard?: string;
	watch?: boolean;
	coverage?: boolean;
	reporter?: string[];
	outputFile?: string;
	failOnWarnings?: boolean;
	passWithNoTests?: boolean;
	verbose?: boolean;
	view?: string;
}

export interface RunFlags extends Omit<RunFlagValues, "maxWorkers" | "timeout" | "retry" | "bail" | "view"> {
	maxWorkers?: number | string;
	timeout?: number;
	retry?: number;
	bail?: number;
	view?: RunView;
}

/** Options that users look for here. Not all of them: the others are "unknown". */
const VITEST_OPTIONS = [
	"alias",
	"allowOnly",
	"bail",
	"browser",
	"coverage",
	"env",
	"environment",
	"fileParallelism",
	"globalSetup",
	"globals",
	"hookTimeout",
	"isolate",
	"maxConcurrency",
	"outputFile",
	"passWithNoTests",
	"pool",
	"projects",
	"provide",
	"repeats",
	"retry",
	"root",
	"sequence",
	"server",
	"setupFiles",
	"shard",
	"teardownTimeout",
	"testNamePattern",
	"testTimeout",
	"typecheck",
	"watch",
];

/** Names of reporters of Vitest */
const VITEST_REPORTERS = [
	"blob",
	"default",
	"dot",
	"github-actions",
	"html",
	"json",
	"junit",
	"tap",
	"tree",
	"verbose",
];

const expected = (what: string) => ({
	error: ({ input }: { input?: unknown }) => `expected ${what}, received ${describeValue(input)}`,
});

function isWorkers(value: unknown): value is number | `${number}%` {
	const count = typeof value === "string" ? Number(/^(\d+)%$/.exec(value)?.[1]) : value;
	return typeof count === "number" && Number.isInteger(count) && count >= 1;
}

function isCount(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

const timeout = z.custom<number>(isDuration, expected("a number of milliseconds, 0 or more"));
const maxWorkers = z.custom<number | `${number}%`>(isWorkers, expected('a number from 1 or a text like "50%"'));
const count = z.custom<number>(isCount, expected("a whole number, 0 or more"));
const view = z.enum(VIEWS, expected('"auto", "live" or "plain"'));
const flag = z.boolean(expected("true or false")).optional();
const patterns = z.array(z.string(expected("a text")), expected("a list of file patterns")).optional();

function reporterProblem(value: unknown): string {
	if (typeof value === "string" && VITEST_REPORTERS.includes(value)) {
		return `"${value}" is a reporter of Vitest. Fix: --reporter ${value}, or reporters in vitest.config.ts`;
	}
	const text = `expected a reporter object, received ${describeValue(value)}`;
	if (typeof value === "function") return `${text}. Fix: create the reporter with new.`;
	return value === "allure" ? `${text}. Fix: new AllureReporter()` : text;
}

const reporter = z.custom<TestReporter & { prototype?: never }>(
	(value) => isObject(value) && typeof value.name === "string",
	{ error: ({ input }) => reporterProblem(input) }
);

const runConfigSchema = z
	.strictObject(
		{
			include: patterns,
			exclude: patterns,
			parallel: flag,
			maxWorkers: maxWorkers.optional(),
			timeout: timeout.optional(),
			failOnWarnings: flag,
			verbose: flag,
			view: view.optional(),
			reporters: z.array(reporter, expected("a list of reporters of testurio")).optional(),
		},
		{
			error: (issue) => (issue.code === "invalid_type" ? expected("an object").error(issue) : undefined),
		}
	)
	.superRefine(({ parallel, maxWorkers }, context) => {
		if (maxWorkers === undefined || parallel) return;
		context.addIssue({ code: "custom", path: ["maxWorkers"], message: "needs parallel: true" });
	});

/**
 * The section `run` of a config, and what is wrong with it: one text for each mistake.
 *
 * @param extension - Of the file. Only code can create a reporter
 */
export function checkRunConfig(file: unknown, extension: string): { config?: RunConfig; issues: string[] } {
	if (!isObject(file)) return { issues: [`config: expected an object, received ${describeValue(file)}`] };
	const { run, ...others } = file;
	const issues = Object.keys(others)
		.filter((key) => !Object.hasOwn(configSchema.shape, key))
		.map((key) => `config: Unrecognized key: "${key}"`);
	if (/^\.(json|ya?ml)$/.test(extension) && isObject(run) && run.reporters !== undefined) {
		issues.push("run.reporters: reporter objects need a config file in TypeScript or JavaScript");
		return { issues };
	}
	const result = runConfigSchema.optional().safeParse(run);
	if (!result.success) return { issues: [...issues, ...result.error.issues.flatMap(issueTexts)] };
	const { parallel, maxWorkers, ...common } = result.data ?? {};
	return { config: parallel ? { ...common, parallel, maxWorkers } : { ...common, parallel }, issues };
}

function issueTexts(issue: z.core.$ZodIssue): string[] {
	const place = issue.path.reduce<string>(
		(text, part) => text + (typeof part === "number" ? `[${part}]` : `.${String(part)}`),
		"run"
	);
	if (issue.code !== "unrecognized_keys") return [`${place}: ${issue.message}`];
	return issue.keys.map((key) => `${place}.${key}: ${unknownOption(key)}`);
}

function unknownOption(name: string): string {
	if (VITEST_OPTIONS.includes(name)) return "this is an option of Vitest, set it in vitest.config.ts";
	const similar = Object.keys(runConfigSchema.shape).find((known) => isSimilar(name, known));
	return `unknown option${similar ? `, did you mean "${similar}"?` : ""}`;
}

/** A number, or the text for the message */
function numberOf(text: string): number | string {
	return text.trim() === "" || Number.isNaN(Number(text)) ? text : Number(text);
}

export function checkFlags(values: RunFlagValues, config: RunConfig): RunFlags {
	const { maxWorkers: workers, timeout: limit, retry, bail, view: shown, ...others } = values;
	const check = <T>(name: string, schema: z.ZodType<T>, text: string | undefined): T | undefined => {
		if (text === undefined) return undefined;
		const result = schema.safeParse(numberOf(text));
		if (!result.success) throw runError(`--${name}: ${result.error.issues[0].message}`);
		return result.data;
	};
	const flags = {
		...others,
		maxWorkers: check("max-workers", maxWorkers, workers),
		timeout: check("timeout", timeout, limit),
		retry: check("retry", count, retry),
		bail: check("bail", count, bail),
		view: check("view", view, shown),
	};
	if (flags.maxWorkers !== undefined && !(values.parallel ?? config.parallel)) {
		throw runError("--max-workers: needs --parallel");
	}
	return flags;
}
