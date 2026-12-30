/**
 * Runs the tests for `testurio run`: Vitest with our reporter, our signal handlers and our exit codes.
 */

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { TestReporter } from "testurio";
import { isObject, pathBelow } from "testurio/internal";
import { configDefaults } from "vitest/config";
import {
	type CliOptions,
	createCLI,
	startVitest,
	type TestCase,
	type TestModule,
	type TestProject,
	type TestSpecification,
	type Vite,
	type Vitest,
} from "vitest/node";
import { readKeptState } from "./kept-log";
import type { ReporterView } from "./live/view";
import type { CommandSettings } from "./messages";
import { shareProcesses } from "./processes";
import { RunError } from "./run-error";
import { chooseReporters, isOwnName, isTerminalName, type OutputFile, type RunHooks } from "./run-reporters";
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
	/** For the reporter of the flag that writes a file */
	outputFile?: string;
	failOnWarnings?: boolean;
	passWithNoTests?: boolean;
	verbose?: boolean;
	view?: ReporterView;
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
	view?: ReporterView;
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

export interface RunResult {
	exitCode: number;
	/** Nothing ends the process when something of the user keeps it alive. After a run Vitest does it. */
	mustExit: boolean;
}

/**
 * Runs the tests. In watch mode the process ends before the result. Errors of tests are printed; it rejects when
 * Vitest cannot start, for example because of its config.
 */
export async function runTests(options: RunTestsOptions): Promise<RunResult> {
	const { files, passed, isAnswered } = readArguments(options);
	if (isAnswered) return { exitCode: 0, mustExit: true };
	const run = new CommandRun(options, passed);
	const vitest = await Promise.race([startVitest(files, run.options, { plugins: [run.plugin] }), run.lostProcess]);
	if (!vitest) return { exitCode: run.signals.exitCode ?? 1, mustExit: true };
	if (vitest.shouldKeepServer()) await new Promise<void>((resolve) => vitest.onClose(resolve));
	const { exitCode, problem } = run.finish(vitest);
	process.exitCode = exitCode;
	if (!vitest.shouldKeepServer()) await vitest.exit();
	if (problem) throw new RunError(problem);
	return { exitCode, mustExit: false };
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

const FILE_REPORTERS = ["junit", "json", "blob"];

function outputFile({ outputFile: path, reporter = [] }: RunFlags): OutputFile | undefined {
	if (path === undefined) return undefined;
	const names = reporter.filter((name) => FILE_REPORTERS.includes(name));
	if (names.length === 1) return { name: names[0], path };
	throw new RunError(
		"--output-file: needs one --reporter of junit, json or blob. " +
			"For several: -- --outputFile.junit=<path> --outputFile.json=<path>"
	);
}

/** Without the options that are not set: they would hide those of the config */
function setOnly<T extends object>(options: T): Partial<T> {
	const partial: Partial<T> = { ...options };
	for (const key in partial) if (partial[key] === undefined) delete partial[key];
	return partial;
}

class CommandRun implements RunHooks {
	readonly options: CliOptions;
	/**
	 * Resolves when a process has ended while components that it kept were stopping. Vitest would wait a minute for its
	 * answer.
	 */
	readonly lostProcess: Promise<undefined>;
	private readonly keptLog = path.join(tmpdir(), `testurio-${randomUUID()}.jsonl`);
	readonly signals = new RunSignals(() => readKeptState(this.keptLog).running.length > 0);
	private readonly named: readonly string[];
	private readonly output?: OutputFile;
	private readonly verbose: boolean;
	private giveUp = () => {};
	private isLossShown = false;
	private vitest?: Vitest;
	/** Those that the reporters have shown */
	private shownErrors = 0;
	private hasRunTests = false;
	/** Of the tests that the filter keeps none has run */
	private hasSkippedTests = false;

	constructor(
		private readonly run: RunTestsOptions,
		passed: CliOptions
	) {
		// Also when a second Ctrl+C ends the process
		process.once("exit", () => rmSync(this.keptLog, { force: true }));
		this.lostProcess = new Promise((resolve) => {
			this.giveUp = () => resolve(undefined);
		});
		const { flags, config } = run;
		const { reporter, fileParallelism, ...others } = passed;
		this.named = [...new Set([...(flags.reporter ?? []), ...[reporter ?? []].flat()])].filter(
			(name) => typeof name === "string" && !isOwnName(name)
		);
		const terminal = this.named.find(isTerminalName);
		if (flags.view && terminal) {
			throw new RunError(`--view: --reporter ${terminal} prints instead of testurio. Fix: remove one of them.`);
		}
		this.output = outputFile(flags);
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
			for (const name of ["include", "exclude"] as const) {
				if (!settings[name] || !test.projects?.length) continue;
				throw new RunError(`run.${name}: vitest.config.ts has projects. Fix: set "${name}" in each of them.`);
			}
			const options = { verbose: this.verbose, reporters: settings.reporters, view: flags.view ?? settings.view };
			test.reporters = chooseReporters({
				configured: reporters,
				named,
				output: this.output,
				options,
				hooks: this,
			});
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
			keptLog: this.keptLog,
			printsKeptErrors: vitest.config.watch,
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
		this.signals.filesQueued();
	}

	async afterTests(modules: readonly TestModule[]): Promise<void> {
		this.signals.end();
		this.shownErrors = this.vitest?.state.getUnhandledErrors().length ?? 0;
		const tests = modules.flatMap((module) => [...module.children.allTests()]);
		this.hasRunTests = tests.some((test) => ["passed", "failed"].includes(test.result().state));
		this.hasSkippedTests = !this.hasRunTests && tests.some((test) => this.isKept(test));
		if (!this.vitest || this.vitest.config.watch) return;
		this.watchKept(this.vitest);
		await this.keptStopped(this.vitest.config.teardownTimeout);
	}

	/** They may need a server that ends in the teardown of globalSetup, for example to remove their data */
	private async keptStopped(limit: number): Promise<void> {
		const endsAt = performance.now() + limit;
		const isRunning = () => readKeptState(this.keptLog).running.some(({ pid }) => isAlive(pid));
		while (isRunning() && performance.now() < endsAt) await delay(10);
	}

	/** By the filter. Of a test that `skip` leaves out nobody tells whether its tags match */
	private isKept({ fullName, options }: TestCase): boolean {
		if (options.mode === "run") return true;
		const pattern = this.vitest?.getGlobalTestNamePattern();
		return pattern !== undefined && fullName.match(pattern) !== null && !this.vitest?.config.tagsFilter?.length;
	}

	/** From the end of the tests to the end of the command */
	private async watchKept(vitest: Vitest): Promise<void> {
		for (;;) {
			await delay(200, undefined, { ref: false });
			const { running } = readKeptState(this.keptLog);
			if (running.length === 0) return;
			if (running.every(({ pid }) => isAlive(pid))) continue;
			this.showLoss(vitest);
			// The teardown of globalSetup may run
			await delay(vitest.config.teardownTimeout, undefined, { ref: false });
			return this.giveUp();
		}
	}

	/** @returns Whether components have not stopped */
	private showLoss({ logger }: Vitest): boolean {
		const { running } = readKeptState(this.keptLog);
		if (running.length === 0) return false;
		if (!this.isLossShown) {
			const names = running.flatMap(({ components }) => components).join(", ");
			logger.error(
				`Not stopped, because the process with the tests ended or did not answer any more: ${names}.\n` +
					'  They have lifetime "run" and stop after the last file. A port, a container or data may be left.'
			);
		}
		this.isLossShown = true;
		return true;
	}

	/** After all processes with tests have ended */
	finish(vitest: Vitest): { exitCode: number; problem?: string } {
		const { config, logger, state } = vitest;
		// One of them may have come to Vitest too
		const known = state.getUnhandledErrors().map((error) => (isObject(error) ? String(error.message ?? "") : ""));
		const lateTexts = readKeptState(this.keptLog).errors.filter(
			(text) => !known.some((one) => one && text.includes(one))
		);
		for (const text of lateTexts) logger.error(text);
		const isLost = this.showLoss(vitest);
		const unhandled = config.dangerouslyIgnoreUnhandledErrors ? [] : state.getUnhandledErrors().slice(this.shownErrors);
		for (const error of unhandled) logger.printError(error, { fullStack: true, type: "Unhandled Error" });
		if (this.signals.exitCode !== undefined) return { exitCode: this.signals.exitCode };

		const isFailed = isLost || lateTexts.length + unhandled.length > 0;
		const exitCode = Number(process.exitCode ?? 0) || Number(isFailed);
		const { testNamePattern: pattern, tagsFilter = [], passWithNoTests, shard, watch } = config;
		const filters = [
			...(pattern ? [`-t "${this.options.testNamePattern ?? pattern}"`] : []),
			...tagsFilter.map((filter) => `--tagsFilter "${filter}"`),
		];
		// Without a filter all tests are skipped by the code. One shard does not know the tests of the others
		const isEmpty = filters.length > 0 && !this.hasRunTests && !passWithNoTests && !watch && !shard;
		if (exitCode !== 0 || !isEmpty) return { exitCode };
		if (this.hasSkippedTests) {
			const problem = `All tests that match ${filters.join(" and ")} are skipped. --pass-with-no-tests accepts it.`;
			return { exitCode: 1, problem };
		}
		const fix = pattern ? 'Fix: names are joined with " > ", as in the output. ' : "";
		const problem = `No test matches ${filters.join(" and ")}. ${fix}--pass-with-no-tests accepts an empty run.`;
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

function isAlive(pid: number): boolean {
	try {
		return process.kill(pid, 0);
	} catch {
		return false;
	}
}
