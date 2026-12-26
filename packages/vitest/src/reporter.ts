/**
 * The reporter of testurio for Vitest: lines with steps and warnings, and the reporters of testurio once for all files.
 *
 * @example
 * ```typescript
 * // vitest.config.ts
 * import { AllureReporter } from "@testurio/reporter-allure";
 * import TesturioReporter from "@testurio/vitest/reporter";
 * import { defineConfig } from "vitest/config";
 *
 * export default defineConfig({
 *   test: {
 *     reporters: [new TesturioReporter({ reporters: [new AllureReporter()] }), "junit"],
 *   },
 * });
 * ```
 */

import { stripVTControlCharacters, styleText } from "node:util";
import type { TestReporter, TestStepResult } from "testurio";
import {
	checkBoolean,
	checkOptions,
	checkReporter,
	invalidOption,
	type OptionCheck,
	redactText,
	safeStringify,
	shorten,
	toError,
} from "testurio/internal";
import type { TestArtifact } from "vitest";
import {
	type ReportedHookContext,
	type TestCase,
	type TestModule,
	type TestSpecification,
	type TestSuite,
	VerboseReporter,
	type Vitest,
	version,
} from "vitest/node";
import { Bridge, homeOf, sentResult } from "./bridge";
import type { LiveView } from "./live/live-view";
import { STEP_SIGNS, stepText } from "./live/step-line";
import { LastText, leadStreams, type Terminal } from "./live/streams";
import { isLive, type ReporterView, secondReporter, VIEWS } from "./live/view";
import { hiddenWarnings } from "./messages";
import { oneProcessProject } from "./processes";
import { checkVersion } from "./version";

export interface TesturioReporterOptions {
	/** Print the steps of all test cases, and the contents of messages. Default false */
	verbose?: boolean;
	/** Reporters of testurio, one object for all files. A class without `new` does not compile. */
	reporters?: ReadonlyArray<TestReporter & { prototype?: never }>;
	/**
	 * What the terminal shows during the run. `"live"`: the running test cases with their steps. `"plain"`: only lines
	 * that stay. Default `"auto"`: live in a terminal, plain in CI and everywhere else
	 */
	view?: ReporterView;
}

const checkReporters: OptionCheck = (owner, path, value) => {
	if (!Array.isArray(value)) throw invalidOption(owner, path, "a list of reporters of testurio", value);
	for (const reporter of value) checkReporter({ method: path, owner }, reporter);
};

const checkView: OptionCheck = (owner, path, value) => {
	if (!VIEWS.some((view) => view === value)) throw invalidOption(owner, path, '"auto", "live" or "plain"', value);
};

const OPTION_RULES = { verbose: checkBoolean, reporters: checkReporters, view: checkView } satisfies Record<
	keyof TesturioReporterOptions,
	OptionCheck
>;

/** Characters of a payload that are printed */
const PAYLOAD_LIMIT = 1000;

type EndArguments = Parameters<VerboseReporter["onTestRunEnd"]>;
type LogArguments = Parameters<VerboseReporter["onUserConsoleLog"]>;
type SummaryArguments = Parameters<VerboseReporter["reportTestSummary"]>;

export class TesturioReporter extends VerboseReporter {
	/** With what the messages of all steps contain */
	private readonly showsAll: boolean;
	private readonly reporters: readonly TestReporter[];
	private bridge = new Bridge([]);
	/** For the summary: each text of a test counts once */
	private warningCount = 0;
	private readonly view: ReporterView;
	/** Set when the live view was chosen and has not failed */
	private terminal?: { terminal: Terminal; lastText: LastText };
	/** Only during a run */
	private live?: LiveView;

	constructor(options: TesturioReporterOptions = {}) {
		checkVersion(version);
		checkOptions("TesturioReporter", options, OPTION_RULES);
		// Without the window of Vitest: it would write to the same lines, and a plain view has none
		super({ summary: false });
		this.showsAll = options.verbose === true;
		this.reporters = [...(options.reporters ?? [])];
		this.view = options.view ?? "auto";
	}

	override onInit(vitest: Vitest): void {
		super.onInit(vitest);
		const { logger, config } = vitest;
		const terminal: Terminal = logger.outputStream;
		const isTerminal = isLive(this.view, terminal, process.env);
		if (this.view === "live" && !isTerminal) this.log("The live view needs a terminal.");
		if (!isTerminal) return;
		const other = secondReporter(config.reporters);
		if (other) {
			this.log(`TesturioReporter: remove "${other}" from reporters, both write to the terminal.`);
			return;
		}
		this.terminal = { terminal, lastText: new LastText({ terminal, errors: logger.errorStream }) };
		leadStreams(logger, (write, endsLine) => this.print(write, endsLine));
		// Also for Ctrl+C and process.exit()
		logger.onTerminalCleanup(() => this.endLive());
	}

	/** Vitest waits for it before it starts the tests */
	override async onTestRunStart(specifications: readonly TestSpecification[]): Promise<void> {
		super.onTestRunStart(specifications);
		this.bridge = new Bridge(this.reporters, this.hasBlob());
		this.warningCount = 0;
		await this.startLive();
		const steps = this.live !== undefined;
		const payloads = this.showsAll || this.reporters.some(({ needsPayloads }) => needsPayloads);
		const oneProcess = await oneProcessProject(specifications);
		for (const project of this.ctx.projects) {
			project.provide("testurio", { oneProcess: project === oneProcess, steps, payloads });
		}
	}

	/** The reporter "blob" writes everything into a file at the end, and the merged run needs the payloads */
	private hasBlob(): boolean {
		return this.ctx.config.reporters.some((one) => (Array.isArray(one) ? one[0] : one) === "blob");
	}

	override onTestModuleQueued(module: TestModule): void {
		super.onTestModuleQueued(module);
		this.tellLive((live) => live.fileQueued(module));
	}

	override onTestModuleCollected(module: TestModule): void {
		super.onTestModuleCollected(module);
		this.tellLive((live) => live.fileLoaded(module));
	}

	override onHookStart(hook: ReportedHookContext): void {
		super.onHookStart(hook);
		this.tellLive((live) => live.hookStarted(hook));
	}

	override onHookEnd(hook: ReportedHookContext): void {
		super.onHookEnd(hook);
		this.tellLive((live) => live.hookEnded(hook));
	}

	override onTestCaseReady(test: TestCase): void {
		super.onTestCaseReady(test);
		this.bridge.testStarted(test);
		this.tellLive((live) => live.testStarted(test));
	}

	onTestCaseArtifactRecord(test: TestCase, artifact: TestArtifact): void {
		if (artifact.type === "testurio:step") this.tellLive((live) => live.stepsChanged(test, artifact));
	}

	override onUserConsoleLog(...log: LogArguments): void {
		this.print(() => super.onUserConsoleLog(...log));
	}

	override onTestCaseResult(test: TestCase): void {
		this.tellLive((live) => live.testEnded(test));
		this.print(() => this.printTest(test));
	}

	private printTest(test: TestCase): void {
		if (!this.isFilteredOut(test)) super.onTestCaseResult(test);
		if (!homeOf(test)) return;
		if (this.showsAll || test.result().state === "failed") this.printSteps(sentResult(test)?.result.steps ?? []);
		this.warningCount += warningsOf(test).size;
		this.bridge.testEnded(test);
	}

	/** `VerboseReporter` prints the texts of errors and warnings with all their lines, and has no option for it */
	override log(...messages: unknown[]): void {
		super.log(...messages.map((one) => (typeof one === "string" ? shortened(one) : one)));
	}

	/** Also why a test was skipped */
	protected override getTestCaseSuffix(test: TestCase): string {
		return belowFirst(super.getTestCaseSuffix(test), 3);
	}

	/** Left out by `-t` */
	private isFilteredOut(test: TestCase): boolean {
		const pattern = this.ctx.getGlobalTestNamePattern();
		return pattern !== undefined && test.result().state === "skipped" && !test.fullName.match(pattern);
	}

	override onTestSuiteResult(suite: TestSuite): void {
		super.onTestSuiteResult(suite);
		this.homeEnded(suite, `${suite.module.relativeModuleId} > ${suite.fullName}`);
	}

	override onTestModuleEnd(module: TestModule): void {
		this.tellLive((live) => live.fileEnded(module));
		super.onTestModuleEnd(module);
		this.homeEnded(module, module.relativeModuleId);
	}

	override async onTestRunEnd(...run: EndArguments): Promise<void> {
		const [modules, , reason] = run;
		this.endLive();
		const warnings = await this.bridge.finish(modules, reason === "interrupted");
		this.printWarnings("reporters", hiddenWarnings(warnings, undefined));
		super.onTestRunEnd(...run);
	}

	override reportTestSummary(...summary: SummaryArguments): void {
		super.reportTestSummary(...summary);
		if (this.warningCount === 0) return;
		this.log(`${styleText("dim", "Warnings".padStart(11))}  ${styleText(["bold", "yellow"], `${this.warningCount}`)}`);
		this.log();
	}

	/** The libraries of the live view are loaded only when it is used */
	private async startLive(): Promise<void> {
		if (!this.terminal) return;
		try {
			const { LiveView } = await import("./live/live-view");
			this.live = new LiveView({ ...this.terminal, onError: (error) => this.liveFailed(error) });
		} catch (error) {
			this.liveFailed(error);
		}
	}

	private endLive(): void {
		const { live } = this;
		this.live = undefined;
		live?.stop();
	}

	/** An error of the live view changes nothing but the view */
	private tellLive(tell: (live: LiveView) => void): void {
		if (!this.live) return;
		try {
			tell(this.live);
		} catch (error) {
			this.liveFailed(error);
		}
	}

	private liveFailed(error: unknown): void {
		if (!this.terminal) return;
		this.terminal = undefined;
		try {
			this.endLive();
		} catch {
			// The first error is told
		}
		this.log(`The live view stopped: ${redactText(toError(error).message)}`);
	}

	/** Prints lines that stay, all above the live part */
	private print<T>(print: () => T, endsLine?: boolean): T {
		if (this.live) return this.live.above(print, endsLine);
		return this.terminal ? this.terminal.lastText.around(print, endsLine) : print();
	}

	private homeEnded(home: TestSuite | TestModule, place: string): void {
		const end = home.meta().testurio?.end;
		if (end) this.printWarnings(place, hiddenWarnings(end.warnings, end.error));
		this.bridge.suiteEnded(home);
	}

	/** Those outside of the tests, in the form that Vitest has for those of a test */
	private printWarnings(place: string, texts: readonly string[]): void {
		if (texts.length === 0) return;
		this.warningCount += texts.length;
		this.log(`   ${styleText("blue", "❯")} ${styleText("gray", place)} ${styleText("bold", "warning")}`);
		for (const text of texts) this.log(`     ${styleText("blue", "↳")} ${text}`);
	}

	private printSteps(steps: readonly TestStepResult[]): void {
		for (const step of steps) {
			this.log(`     ${stepLine(step)}`);
			if (!this.showsAll) continue;
			for (const [name, value] of Object.entries(step.metadata ?? {})) {
				if (value === undefined) continue;
				this.log(styleText("gray", `         ${name} ${oneLine(value)}`));
			}
		}
	}
}

export default TesturioReporter;

/** Of all tries */
function warningsOf(test: TestCase): Set<string> {
	const results = test.artifacts().flatMap((artifact) => (artifact.type === "testurio:result" ? artifact.result : []));
	return new Set(results.flatMap(({ warnings, error }) => hiddenWarnings(warnings, error)));
}

/** The first line of an error, because "Failed Tests" has the whole one, and all lines of a warning */
function shortened(text: string): string {
	const plain = stripVTControlCharacters(text);
	if (plain.startsWith("     ↳ ")) return belowFirst(text, 7);
	const sign = "   → ";
	if (!plain.startsWith(sign) || !plain.includes("\n")) return text;
	const [line] = plain.slice(sign.length).trimStart().split(/\r?\n/);
	// In the colour that Vitest has chosen
	const [color] = text.split(sign);
	return `${color}${sign}${line}${color && text.slice(text.lastIndexOf("\u001b"))}`;
}

/** Moves all lines but the first one to the right */
function belowFirst(text: string, columns: number): string {
	return text.replaceAll(/\n(?=.)/g, `\n${" ".repeat(columns)}`);
}

function stepLine(step: TestStepResult): string {
	const status = step.status ?? (step.passed ? "passed" : "failed");
	const { sign, style } = STEP_SIGNS[status];
	const text = `${step.stepNumber} ${stepText(step)}`;
	return status === "skipped" ? styleText(style, `${sign} ${text}`) : `${styleText(style, sign)} ${text}`;
}

function oneLine(value: unknown): string {
	const text = safeStringify(value, { maxBytes: Number.POSITIVE_INFINITY });
	return shorten(JSON.stringify(JSON.parse(text)), PAYLOAD_LIMIT);
}
