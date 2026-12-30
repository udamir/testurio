/**
 * The reporters of `testurio run`: ours in the place of those that write to the terminal, beside all others of the user.
 */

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
import { reporterStates } from "./reporter-options";
import { RunError } from "./run-error";
import { RunOrder } from "./run-order";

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
	/** Vitest waits for it before the teardown of globalSetup */
	afterTests(modules: readonly TestModule[]): Promise<void>;
}

/** The reporter of --output-file, and its path */
export interface OutputFile {
	name: string;
	path: string;
}

export interface ReporterChoice {
	/** Those of the user in vitest.config.ts, or the defaults of Vitest */
	configured: readonly Entry[];
	/** Names of the flag */
	named: readonly string[];
	/** --output-file */
	output?: OutputFile;
	/** Of the command. The options of a TesturioReporter in vitest.config.ts are added */
	options: TesturioReporterOptions;
	hooks: RunHooks;
}

export function chooseReporters(choice: ReporterChoice): Entry[] {
	const { configured, named, output, options, hooks } = choice;
	const others = configured.filter((entry) => !isTerminal(entry) && !ownReporter(entry));
	const own = configured.map(ownReporter).filter((one) => one !== undefined);
	const extended = extendedReporter(own, named);
	const joined = joinOptions(
		options,
		own.map((reporter) => reporterStates.get(reporter)?.options ?? {})
	);
	const configuredOptions = (name: string) => others.map(splitEntry).find((entry) => entry.name === name)?.options;
	const rest = [
		...others.filter((entry) => !named.includes(splitEntry(entry).name ?? "")),
		// The options that the config has for a reporter stay
		...named.map((name): Entry => {
			const file = name === output?.name ? { outputFile: output.path } : {};
			return [name, { ...configuredOptions(name), ...file }];
		}),
	];
	const beforeTests = (specifications: readonly TestSpecification[]) => hooks.beforeTests(specifications);
	if (!extended && named.some(isTerminalName)) {
		return [new HookReporter(hooks), new SilentReporter(joined, beforeTests), ...rest];
	}
	const reporter = extended ?? new TesturioReporter(joined);
	reporterStates.set(reporter, { options: joined, beforeTests });
	return [new HookReporter(hooks), reporter, ...rest];
}

/** That of a class of the user that extends TesturioReporter. It prints, so that no other may do it */
function extendedReporter(own: readonly TesturioReporter[], named: readonly string[]): TesturioReporter | undefined {
	const [reporter, second] = own.filter((one) => one.constructor !== TesturioReporter);
	if (!reporter) return undefined;
	const { name } = reporter.constructor;
	if (second) {
		throw new RunError(
			`vitest.config.ts has two reporters that extend TesturioReporter, ${name} and ${second.constructor.name}, ` +
				"and both would print the results. Fix: keep one of them."
		);
	}
	const terminal = named.find(isTerminalName);
	if (terminal === undefined) return reporter;
	throw new RunError(
		`--reporter ${terminal}: vitest.config.ts has the reporter ${name}, which extends TesturioReporter, ` +
			`and both would print the results. Fix: remove the flag, or remove ${name}.`
	);
}

function joinOptions(
	command: TesturioReporterOptions,
	own: readonly TesturioReporterOptions[]
): TesturioReporterOptions {
	const { reporters = [] } = command;
	const others = own.flatMap((options) => options.reporters ?? []);
	const twice = reporters.find((one) => !others.includes(one) && others.some(({ name }) => name === one.name));
	if (twice) {
		throw new RunError(
			`The reporter "${twice.name}" is in run.reporters of testurio.config.ts and in TesturioReporter of ` +
				"vitest.config.ts, so each test would be reported twice.\n" +
				"  Fix: remove it from testurio.config.ts. testurio run uses the one of vitest.config.ts too."
		);
	}
	return {
		view: [command, ...own].find(({ view }) => view)?.view,
		verbose: [command, ...own].some(({ verbose }) => verbose === true),
		reporters: [...new Set([...reporters, ...others])],
	};
}

/** `testurio run` has it already */
export function isOwnName(name: string): boolean {
	return name === OWN_NAME;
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
function ownReporter(entry: Entry): TesturioReporter | undefined {
	const { name, options } = splitEntry(entry);
	if (name === undefined) return entry instanceof TesturioReporter ? entry : undefined;
	// Checks the options, as Vitest does when it creates it
	return isOwnName(name) ? new TesturioReporter(options) : undefined;
}

class HookReporter implements Reporter {
	constructor(private readonly hooks: RunHooks) {}

	onInit(vitest: Vitest): void {
		this.hooks.onInit(vitest);
	}

	onTestModuleQueued(): void {
		this.hooks.onFileQueued();
	}

	onTestRunEnd(modules: readonly TestModule[]): Promise<void> {
		return this.hooks.afterTests(modules);
	}
}

/** Beside a reporter of Vitest that writes to the terminal: the reporters of testurio go on */
class SilentReporter implements Reporter {
	private vitest?: Vitest;
	private bridge = new Bridge([]);
	private readonly order = new RunOrder();

	constructor(
		private readonly options: TesturioReporterOptions,
		private readonly beforeTests: RunHooks["beforeTests"]
	) {}

	onInit(vitest: Vitest): void {
		this.vitest = vitest;
	}

	async onTestRunStart(specifications: readonly TestSpecification[]): Promise<void> {
		if (this.vitest) await this.order.start(this.vitest, () => this.startRun(specifications));
	}

	private async startRun(specifications: readonly TestSpecification[]): Promise<void> {
		await this.beforeTests(specifications);
		const { reporters = [] } = this.options;
		const keepsPayloads = this.vitest?.config.reporters.some((entry) => splitEntry(entry).name === "blob");
		this.bridge = new Bridge(reporters, keepsPayloads);
		const payloads = reporters.some(({ needsPayloads }) => needsPayloads);
		const oneProcess = await oneProcessProject(specifications);
		for (const project of this.vitest?.projects ?? []) {
			project.provide("testurio", { oneProcess: project === oneProcess, steps: false, payloads });
		}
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

	async onTestRunEnd(...[modules, errors, reason]: Parameters<NonNullable<Reporter["onTestRunEnd"]>>): Promise<void> {
		try {
			const unhandled = this.vitest?.config.dangerouslyIgnoreUnhandledErrors ? [] : errors;
			const warnings = await this.bridge.finish(modules, unhandled, reason === "interrupted");
			for (const text of hiddenWarnings(warnings, undefined)) console.warn(text);
		} finally {
			this.order.end();
		}
	}
}
