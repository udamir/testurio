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

import { styleText } from "node:util";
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
import type { TestArtifact, TestError } from "vitest";
import {
	type ReportedHookContext,
	type TestCase,
	type TestModule,
	type TestResult,
	type TestSpecification,
	type TestSuite,
	VerboseReporter,
	type Vitest,
	version,
} from "vitest/node";
import { Bridge, homeOf, sentResult, sentResults } from "./bridge";
import { errorLine } from "./error-line";
import type { LiveView } from "./live/live-view";
import { secondReporter } from "./live/second-reporter";
import { STEP_SIGNS, stepText } from "./live/step-line";
import { Output, type Terminal } from "./live/streams";
import { isLive, type ReporterView, VIEWS } from "./live/view";
import { hiddenWarnings, type ResultMessage } from "./messages";
import { oneProcessProject } from "./processes";
import { reporterStates } from "./reporter-options";
import { RunOrder } from "./run-order";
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
type SummaryArguments = Parameters<VerboseReporter["reportTestSummary"]>;

export class TesturioReporter extends VerboseReporter {
	/** With what the messages of all steps contain */
	private showsAll = false;
	private reporters: readonly TestReporter[] = [];
	private bridge = new Bridge([]);
	/** Those of this run whose lines are printed */
	private ended = new WeakSet<TestCase>();
	/** For the summary: each text of a test counts once */
	private warningCount = 0;
	private readonly order = new RunOrder();
	/** Set when the live view was chosen and has not failed */
	private output?: Output;
	/** Only during a run */
	private live?: LiveView;

	constructor(options: TesturioReporterOptions = {}) {
		checkVersion(version);
		checkOptions("TesturioReporter", options, OPTION_RULES);
		// Without the window of Vitest: it would write to the same lines, and a plain view has none
		super({ summary: false });
		reporterStates.set(this, { options: { ...options, reporters: [...(options.reporters ?? [])] } });
	}

	override onInit(vitest: Vitest): void {
		super.onInit(vitest);
		try {
			this.output = this.chooseOutput(vitest);
		} catch (error) {
			this.liveFailed(error);
		}
	}

	/** undefined: the view is plain */
	private chooseOutput(vitest: Vitest): Output | undefined {
		const { logger, config } = vitest;
		const view = reporterStates.get(this)?.options.view ?? "auto";
		const terminal: Terminal = logger.outputStream;
		if (!isLive(view, terminal, process.env)) {
			if (view === "live") this.log("The live view needs a terminal.");
			return undefined;
		}
		const other = secondReporter(config.reporters, this);
		if (other) {
			this.log(`TesturioReporter: remove "${other}" from reporters, both write to the terminal.`);
			return undefined;
		}
		const output = new Output(terminal, logger.errorStream);
		// Also for Ctrl+C and process.exit()
		logger.onTerminalCleanup(() => this.endLive());
		vitest.onClose(() => output.close());
		return output;
	}

	/** Vitest waits for it before it starts the tests */
	override onTestRunStart(specifications: readonly TestSpecification[]): Promise<void> {
		return this.order.start(this.ctx, () => this.startRun(specifications));
	}

	private async startRun(specifications: readonly TestSpecification[]): Promise<void> {
		// That of a run whose end nobody has told
		this.endLive();
		const state = reporterStates.get(this);
		await state?.beforeTests?.(specifications);
		super.onTestRunStart(specifications);
		this.showsAll = state?.options.verbose === true;
		this.reporters = state?.options.reporters ?? [];
		this.bridge = new Bridge(this.reporters, this.hasBlob());
		this.ended = new WeakSet();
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

	override onTestCaseResult(test: TestCase): void {
		// After Ctrl+C Vitest tells the results of a file once more, also of tests that have passed
		if (this.ended.has(test)) return;
		if (test.result().state !== "pending") this.ended.add(test);
		this.tellLive((live) => live.testEnded(test));
		if (!this.isFilteredOut(test)) super.onTestCaseResult(withShortTexts(test));
		if (!homeOf(test)) return;
		if (this.showsAll || test.result().state === "failed") this.printSteps(sentResult(test)?.result.steps ?? []);
		this.warningCount += warningsOf(test).size;
		this.bridge.testEnded(test);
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
		const [modules, unhandledErrors, reason] = run;
		try {
			this.endLive();
			const unhandled = this.ctx.config.dangerouslyIgnoreUnhandledErrors ? [] : unhandledErrors;
			const warnings = await this.bridge.finish(modules, unhandled, reason === "interrupted");
			this.printWarnings("reporters", hiddenWarnings(warnings, undefined));
			super.onTestRunEnd(...run);
		} finally {
			this.order.end();
		}
	}

	override reportTestSummary(...summary: SummaryArguments): void {
		super.reportTestSummary(...summary);
		if (this.warningCount === 0) return;
		this.log(`${styleText("dim", "Warnings".padStart(11))}  ${styleText(["bold", "yellow"], `${this.warningCount}`)}`);
		this.log();
	}

	/** The libraries of the live view are loaded only when it is used */
	private async startLive(): Promise<void> {
		if (!this.output) return;
		try {
			const { LiveView } = await import("./live/live-view");
			const hasProjects = this.ctx.projects.length > 1;
			this.live = new LiveView({ output: this.output, hasProjects, onError: (error) => this.liveFailed(error) });
		} catch (error) {
			this.liveFailed(error);
		}
	}

	private endLive(): void {
		this.tellLive((live) => {
			this.live = undefined;
			live.stop();
		});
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

	/** Only the first error is told, and there is no live view any more */
	private liveFailed(error: unknown): void {
		const { live } = this;
		this.live = undefined;
		this.output = undefined;
		try {
			live?.stop();
		} catch {
			// It has the same reason
		}
		this.log(`The live view stopped: ${redactText(toError(error).message)}`);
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
		for (const text of texts) this.log(`     ${styleText("blue", "↳")} ${belowFirst(text, 7)}`);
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
	return new Set(sentResults(test).flatMap(({ result }) => hiddenWarnings(result.warnings, result.error)));
}

/**
 * The same test with one line for each error, and with the other lines of warnings and notes below their first one.
 * `VerboseReporter` prints whole texts, and has no option for it.
 */
function withShortTexts(test: TestCase): TestCase {
	const result = (): TestResult => {
		const own = test.result();
		if (own.state === "skipped") return { ...own, note: own.note && belowFirst(own.note, 3) };
		if (own.state !== "failed") return own;
		const errors = own.errors.map((error) => ({ ...error, message: errorLine(error, resultWith(test, error)) }));
		return { ...own, errors };
	};
	const annotations = () => test.annotations().map((one) => ({ ...one, message: belowFirst(one.message, 7) }));
	return new Proxy(test, {
		get(_, name) {
			if (name === "result") return result;
			if (name === "annotations") return annotations;
			// Its fields and methods work only on the test itself
			const value: unknown = Reflect.get(test, name);
			return typeof value === "function" ? value.bind(test) : value;
		},
	});
}

/** What the try with this error has sent */
function resultWith(test: TestCase, { message }: TestError): ResultMessage | undefined {
	const index = test.attempts().findIndex(({ errors }) => errors?.some((error) => error.message === message));
	return sentResults(test).find(({ attempt }) => attempt === index + 1)?.result;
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
