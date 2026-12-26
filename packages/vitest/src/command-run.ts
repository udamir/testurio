/**
 * Runs the tests for `testurio run`: Vitest with our reporter, our signal handlers and our exit codes.
 */

import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestReporter } from "testurio";
import { isObject, pathBelow } from "testurio/internal";
import { configDefaults } from "vitest/config";
import {
	type CliOptions,
	createCLI,
	startVitest,
	type TestModule,
	type TestProject,
	type TestSpecification,
	type Vite,
	type Vitest,
} from "vitest/node";
import type { CommandSettings } from "./messages";
import { shareProcesses } from "./processes";
import { chooseReporters, isTerminalName, type RunHooks } from "./run-reporters";
import { RunSignals } from "./run-signals";

export interface RunFlags {
	testNamePattern?: string;
	parallel?: boolean;
	maxWorkers?: number | string;
	timeout?: number;
	retry?: number;
	bail?: number;
	shard?: string;
	watch?: boolean;
	coverage?: boolean;
	/** Further reporters of Vitest */
	reporter?: readonly string[];
	/** For the one reporter of the flag, or for those of vitest.config.ts */
	outputFile?: string;
	failOnWarnings?: boolean;
	passWithNoTests?: boolean;
	verbose?: boolean;
}

/** The section `run` of testurio.config.ts */
export interface RunSettings {
	include?: readonly string[];
	exclude?: readonly string[];
	parallel?: boolean;
	maxWorkers?: number | string;
	timeout?: number;
	failOnWarnings?: boolean;
	verbose?: boolean;
	reporters?: ReadonlyArray<TestReporter & { prototype?: never }>;
}

export interface RunTestsOptions {
	/** Parts of the names of test files */
	files: readonly string[];
	/** Of the command line. They win over all others */
	flags: RunFlags;
	config: RunSettings;
	/** The options of Vitest behind `--` */
	vitestArguments: readonly string[];
}

/**
 * Runs the tests and returns the exit code. In watch mode the process ends before that. Errors of tests are printed;
 * it rejects when Vitest cannot start, for example because of its config.
 */
export async function runTests(options: RunTestsOptions): Promise<number> {
	const { files, passed, isAnswered } = readArguments(options);
	if (isAnswered) return 0;
	const run = new CommandRun(options, passed);
	const vitest = await startVitest(files, run.options, { plugins: [run.plugin] });
	if (vitest.shouldKeepServer()) await new Promise<void>((resolve) => vitest.onClose(resolve));
	const { exitCode, problem } = run.finish(vitest);
	process.exitCode = exitCode;
	// Ends the process also when something of the user keeps it alive
	if (!vitest.shouldKeepServer()) await vitest.exit();
	if (problem) throw new RunError(problem);
	return exitCode;
}

/** `passed` are the options behind `--`, by the parser of Vitest. It has answered --help and --version itself. */
function readArguments({ files, vitestArguments }: RunTestsOptions): {
	files: string[];
	passed: CliOptions;
	isAnswered: boolean;
} {
	const parsed = parseArguments(vitestArguments);
	const { help, version: isVersion, exclude, ...passed } = parsed.options;
	if (help || isVersion) return { files: [], passed: {}, isAnswered: true };
	// What the command of Vitest does before it starts
	if (exclude) passed.cliExclude = exclude;
	const filters = [...files, ...parsed.args].map((filter) => path.normalize(filter));
	if (filters.some((filter) => /:\d+$/.test(filter))) passed.includeTaskLocation ??= true;
	return { files: filters, passed, isAnswered: false };
}

/** parseCLI() of Vitest does the same without the checks */
function parseArguments(values: readonly string[]): ReturnType<ReturnType<typeof createCLI>["parse"]> {
	const cli = createCLI();
	try {
		const parsed = cli.parse(["node", "vitest", "run", ...values], { run: false });
		if (parsed.options.help) return parsed;
		// It prints the help itself, but the version only without the word "run"
		if (parsed.options.version) cli.outputVersion();
		cli.matchedCommand?.checkUnknownOptions();
		cli.matchedCommand?.checkOptionValue();
		return parsed;
	} catch (error) {
		throw new RunError(error instanceof Error ? error.message : String(error));
	}
}

/** A mistake of the user: the message says all */
class RunError extends Error {
	override readonly name = "RunError";
}

/** Without the options that are not set: they would hide those of the config */
function setOnly<T extends object>(options: T): Partial<T> {
	const partial: Partial<T> = { ...options };
	for (const key in partial) if (partial[key] === undefined) delete partial[key];
	return partial;
}

class CommandRun implements RunHooks {
	readonly options: CliOptions;
	private readonly signals = new RunSignals();
	private readonly lateErrorsFile = path.join(tmpdir(), `testurio-${randomUUID()}.jsonl`);
	private readonly named: readonly string[];
	/** Named reporters that may write the file of --output-file */
	private readonly writesFile: readonly string[];
	private readonly verbose: boolean;
	private vitest?: Vitest;
	/** Those that the reporters have shown */
	private shownErrors = 0;
	private hasRunTests = false;

	constructor(
		private readonly run: RunTestsOptions,
		passed: CliOptions
	) {
		// Also when a second Ctrl+C ends the process
		process.once("exit", () => rmSync(this.lateErrorsFile, { force: true }));
		const { flags, config } = run;
		const { reporter, fileParallelism, ...others } = passed;
		const files = isObject(others.outputFile) ? others.outputFile : {};
		this.named = [...new Set([...(flags.reporter ?? []), ...[reporter ?? []].flat()])].filter(
			(name) => typeof name === "string"
		);
		this.writesFile = this.named.filter((name) => !isTerminalName(name) && !(name in files));
		if (flags.outputFile && this.writesFile.length > 1) {
			throw new RunError(
				`--output-file: ${this.writesFile.length} reporters cannot write the same file. ` +
					`Fix: -- ${this.writesFile.map((name) => `--outputFile.${name}=<path>`).join(" ")}`
			);
		}
		this.verbose = flags.verbose === true || config.verbose === true;
		const parallel = flags.parallel ?? fileParallelism ?? config.parallel;
		const watch = flags.watch ?? others.watch ?? false;
		this.options = {
			...setOnly({
				include: config.include?.slice(),
				exclude: config.exclude?.slice(),
				maxWorkers: config.maxWorkers,
			}),
			...others,
			...setOnly({
				fileParallelism: parallel,
				testNamePattern: flags.testNamePattern,
				maxWorkers: flags.maxWorkers,
				retry: flags.retry,
				bail: flags.bail,
				shard: flags.shard,
				outputFile: this.writesFile.length === 0 ? flags.outputFile : undefined,
				passWithNoTests: flags.passWithNoTests,
			}),
			...(flags.coverage ? { coverage: { ...others.coverage, enabled: true } } : {}),
			watch,
			run: !watch,
		};
	}

	/** Vitest calls it again when it reads a changed config */
	readonly plugin: Vite.Plugin = {
		name: "testurio:run",
		enforce: "post",
		config: (config) => {
			config.test ??= {};
			const { test } = config;
			const reporters = [test.reporters ?? configDefaults.reporters].flat();
			const { flags, config: settings } = this.run;
			const { named } = this;
			const [writer] = this.writesFile;
			for (const name of ["include", "exclude"] as const) {
				if (!settings[name] || !test.projects?.length) continue;
				throw new RunError(`run.${name}: vitest.config.ts has projects. Fix: set "${name}" in each of them.`);
			}
			const options = { verbose: this.verbose, reporters: settings.reporters };
			const outputFile = flags.outputFile && writer ? { name: writer, path: flags.outputFile } : undefined;
			test.reporters = chooseReporters({ configured: reporters, named, outputFile, options, hooks: this });
		},
		configResolved: () => this.signals.remember(),
	};

	onInit(vitest: Vitest): void {
		this.vitest = vitest;
		this.signals.takeOver(vitest);
		const { flags, config } = this.run;
		const settings: CommandSettings = {
			timeout: flags.timeout,
			defaultTimeout: config.timeout,
			failOnWarnings: flags.failOnWarnings === true || config.failOnWarnings === true,
			printsWarnings: this.named.some(isTerminalName),
			lateErrorsFile: vitest.config.watch ? undefined : this.lateErrorsFile,
		};
		for (const project of vitest.projects) {
			// Neither the user of the command nor vitest.config.ts has decided it
			if (Reflect.get(project.config, "fileParallelism") === undefined) project.config.maxWorkers = 1;
			project.provide("testurioCommand", settings);
		}
	}

	async beforeTests(specifications: readonly TestSpecification[]): Promise<void> {
		const { vitest } = this;
		if (vitest) {
			const modules = await shareProcesses(specifications, (project) => this.hasIsolate(project, vitest));
			if (this.verbose) {
				for (const module of modules) {
					const file = pathBelow(vitest.config.root, module) ?? module;
					vitest.logger.log(`Test files share one process: lifetime "run" in ${file}`);
				}
			}
		}
		this.signals.start();
	}

	onFileQueued(): void {
		this.signals.repeat();
	}

	afterTests(modules: readonly TestModule[]): void {
		this.signals.end();
		this.shownErrors = this.vitest?.state.getUnhandledErrors().length ?? 0;
		this.hasRunTests = modules.some((module) =>
			[...module.children.allTests()].some((test) => ["passed", "failed"].includes(test.result().state))
		);
	}

	/** After all processes with tests have ended */
	finish(vitest: Vitest): { exitCode: number; problem?: string } {
		const { config, logger, state } = vitest;
		const lateTexts = readLines(this.lateErrorsFile);
		for (const text of lateTexts) logger.error(text);
		const unhandled = config.dangerouslyIgnoreUnhandledErrors ? [] : state.getUnhandledErrors().slice(this.shownErrors);
		for (const error of unhandled) logger.printError(error, { fullStack: true, type: "Unhandled Error" });
		if (this.signals.exitCode !== undefined) return { exitCode: this.signals.exitCode };

		const isFailed = lateTexts.length + unhandled.length > 0;
		const exitCode = Number(process.exitCode ?? 0) || Number(isFailed);
		const { testNamePattern: pattern, passWithNoTests } = config;
		const mustRun = pattern && !passWithNoTests && !config.watch;
		if (exitCode !== 0 || this.hasRunTests || !mustRun) return { exitCode };
		const problem =
			`No test matches -t "${this.options.testNamePattern ?? pattern}". ` +
			'Fix: names are joined with " > ", as in the output. --pass-with-no-tests accepts an empty run.';
		return { exitCode: 1, problem };
	}

	/** Whether the user has set `isolate`, for this project or for all */
	private hasIsolate({ name, config }: TestProject, vitest: Vitest): boolean {
		if (setsIsolate(vitest.getRootProject().config)) return true;
		if (!setsIsolate(config)) return false;
		// Vitest always says so for a project that is written in vitest.config.ts
		const entry = vitest.config.projects?.find((one, index) => isObject(one) && projectName(one, index) === name);
		if (!isObject(entry) || typeof entry.extends === "string") return true;
		return isObject(entry.test) && entry.test.isolate !== undefined;
	}
}

/** Vitest keeps the names of the options that were set, for itself */
function setsIsolate(config: object): boolean {
	const provided: unknown = Reflect.get(config, "providedOptions");
	return isObject(provided) && provided.isolate === true;
}

/** As Vitest names it */
function projectName({ test }: Record<string, unknown>, index: number): string {
	const name = isObject(test) ? test.name : undefined;
	return String((isObject(name) ? name.label : name) ?? index);
}

function readLines(file: string): string[] {
	if (!existsSync(file)) return [];
	const lines = readFileSync(file, "utf8").trim().split("\n");
	return lines.map((line) => String(JSON.parse(line)));
}
