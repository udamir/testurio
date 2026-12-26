/**
 * The reporters of `testurio run`: ours in the place of those that write to the terminal, beside all others of the user.
 */

import { isObject } from "testurio/internal";
import {
	type Reporter,
	ReportersMap,
	type TestCase,
	type TestModule,
	type TestSpecification,
	type TestSuite,
	type TestUserConfig,
	type Vitest,
} from "vitest/node";
import { Bridge } from "./bridge";
import { hiddenWarnings } from "./messages";
import { oneProcessProject } from "./processes";
import { TesturioReporter, type TesturioReporterOptions } from "./reporter";
import { reporterOptions } from "./reporter-options";

type Entry = Extract<NonNullable<TestUserConfig["reporters"]>, readonly unknown[]>[number];

/** They write to the terminal: a run has one of them */
const TERMINAL = ["default", "verbose", "dot", "tree", "minimal", "agent", "tap", "tap-flat"] as const;
const TERMINAL_CLASSES: readonly unknown[] = TERMINAL.map((name) => ReportersMap[name]);
const OWN_NAME = "@testurio/vitest/reporter";

/** What the command does at these moments of a run */
export interface RunHooks {
	/** At the start, and again when Vitest has read a changed config */
	onInit(vitest: Vitest): void;
	/** Vitest waits for it before it starts the tests */
	beforeTests(specifications: readonly TestSpecification[]): Promise<void>;
	/** All reporters are ready, a worker loads the first files */
	onFileQueued(): void;
	afterTests(modules: readonly TestModule[]): void;
}

export interface ReporterChoice {
	/** Those of the user in vitest.config.ts, or the defaults of Vitest */
	configured: readonly Entry[];
	/** Names of the flag */
	named: readonly string[];
	/** Path of --output-file, and the named reporter that it is for */
	outputFile?: { name: string; path: string };
	/** Of the command. The options of a TesturioReporter in vitest.config.ts are added */
	options: TesturioReporterOptions;
	hooks: RunHooks;
}

export function chooseReporters({ configured, named, outputFile, options, hooks }: ReporterChoice): Entry[] {
	const others = configured.filter((entry) => !isTerminal(entry) && !ownOptions(entry));
	const own = configured.map(ownOptions).filter((one) => one !== undefined);
	const joined: TesturioReporterOptions = {
		verbose: [options, ...own].some(({ verbose }) => verbose === true),
		reporters: [...new Set([options, ...own].flatMap(({ reporters = [] }) => reporters))],
	};
	const ours = named.some(isTerminalName) ? new SilentReporter(joined, hooks) : new CommandReporter(joined, hooks);
	const added = named.map((name): Entry => {
		// The options that the config has for a reporter stay
		const { options = {} } = others.map(splitEntry).find((entry) => entry.name === name) ?? {};
		return [name, outputFile?.name === name ? { ...options, outputFile: outputFile.path } : options];
	});
	return [ours, ...others.filter((entry) => !named.includes(splitEntry(entry).name ?? "")), ...added];
}

export function isTerminalName(name: string): boolean {
	return TERMINAL.some((terminal) => terminal === name);
}

/** An object of a class has no name */
function splitEntry(entry: Entry): { name?: string; options?: Record<string, unknown> } {
	if (typeof entry === "string") return { name: entry };
	return Array.isArray(entry) ? { name: entry[0], options: { ...entry[1] } } : {};
}

function isTerminal(entry: Entry): boolean {
	const { name } = splitEntry(entry);
	// Not a class that extends one of them: that is a reporter of the user
	return name === undefined ? TERMINAL_CLASSES.includes(entry.constructor) : isTerminalName(name);
}

/** undefined: it is not the reporter of testurio */
function ownOptions(entry: Entry): TesturioReporterOptions | undefined {
	const { name, options } = splitEntry(entry);
	if (name === undefined) return isObject(entry) ? reporterOptions.get(entry) : undefined;
	// Checks the options, as Vitest does when it creates it
	return name === OWN_NAME ? reporterOptions.get(new TesturioReporter(options)) : undefined;
}

type ReporterArguments<Name extends keyof TesturioReporter> = TesturioReporter[Name] extends (
	...args: infer Args
) => unknown
	? Args
	: never;

class CommandReporter extends TesturioReporter {
	constructor(
		options: TesturioReporterOptions,
		private readonly hooks: RunHooks
	) {
		super(options);
	}

	override onInit(vitest: Vitest): void {
		super.onInit(vitest);
		this.hooks.onInit(vitest);
	}

	override async onTestRunStart(specifications: readonly TestSpecification[]): Promise<void> {
		await this.hooks.beforeTests(specifications);
		await super.onTestRunStart(specifications);
	}

	override onTestModuleQueued(module: TestModule): void {
		super.onTestModuleQueued(module);
		this.hooks.onFileQueued();
	}

	override async onTestRunEnd(...run: ReporterArguments<"onTestRunEnd">): Promise<void> {
		await super.onTestRunEnd(...run);
		this.hooks.afterTests(run[0]);
	}
}

/** Beside a reporter of Vitest that writes to the terminal: the reporters of testurio go on */
class SilentReporter implements Reporter {
	private vitest?: Vitest;
	private bridge = new Bridge([]);

	constructor(
		private readonly options: TesturioReporterOptions,
		private readonly hooks: RunHooks
	) {}

	onInit(vitest: Vitest): void {
		this.vitest = vitest;
		this.hooks.onInit(vitest);
	}

	async onTestRunStart(specifications: readonly TestSpecification[]): Promise<void> {
		await this.hooks.beforeTests(specifications);
		const { reporters = [] } = this.options;
		const keepsPayloads = this.vitest?.config.reporters.some((entry) => splitEntry(entry).name === "blob");
		this.bridge = new Bridge(reporters, keepsPayloads);
		const payloads = reporters.some(({ needsPayloads }) => needsPayloads);
		const oneProcess = await oneProcessProject(specifications);
		for (const project of this.vitest?.projects ?? []) {
			project.provide("testurio", { oneProcess: project === oneProcess, steps: false, payloads });
		}
	}

	onTestModuleQueued(): void {
		this.hooks.onFileQueued();
	}

	onTestCaseReady(test: TestCase): void {
		this.bridge.testStarted(test);
	}

	onTestCaseResult(test: TestCase): void {
		this.bridge.testEnded(test);
	}

	onTestSuiteResult(suite: TestSuite): void {
		this.bridge.suiteEnded(suite);
	}

	onTestModuleEnd(module: TestModule): void {
		this.bridge.suiteEnded(module);
	}

	async onTestRunEnd(...[modules, , reason]: Parameters<NonNullable<Reporter["onTestRunEnd"]>>): Promise<void> {
		const warnings = await this.bridge.finish(modules, reason === "interrupted");
		for (const text of hiddenWarnings(warnings, undefined)) console.warn(text);
		this.hooks.afterTests(modules);
	}
}
