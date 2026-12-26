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
	safeStringify,
	shorten,
} from "testurio/internal";
import {
	type TestCase,
	type TestModule,
	type TestSpecification,
	type TestSuite,
	VerboseReporter,
	version,
} from "vitest/node";
import { Bridge, homeOf, sentResult } from "./bridge";
import { hiddenWarnings } from "./messages";
import { oneProcessProject } from "./processes";
import { reporterStates } from "./reporter-options";
import { checkVersion } from "./version";

export interface TesturioReporterOptions {
	/** Print the steps of all test cases, and the contents of messages. Default false */
	verbose?: boolean;
	/** Reporters of testurio, one object for all files. A class without `new` does not compile. */
	reporters?: ReadonlyArray<TestReporter & { prototype?: never }>;
}

const checkReporters: OptionCheck = (owner, path, value) => {
	if (!Array.isArray(value)) throw invalidOption(owner, path, "a list of reporters of testurio", value);
	for (const reporter of value) checkReporter({ method: path, owner }, reporter);
};

const OPTION_RULES = { verbose: checkBoolean, reporters: checkReporters } satisfies Record<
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
	/** For the summary: each text of a test counts once */
	private warningCount = 0;

	constructor(options: TesturioReporterOptions = {}) {
		checkVersion(version);
		checkOptions("TesturioReporter", options, OPTION_RULES);
		super();
		reporterStates.set(this, { options: { ...options, reporters: [...(options.reporters ?? [])] } });
	}

	/** Vitest waits for it before it starts the tests */
	override async onTestRunStart(specifications: readonly TestSpecification[]): Promise<void> {
		const state = reporterStates.get(this);
		await state?.beforeTests?.(specifications);
		super.onTestRunStart(specifications);
		this.showsAll = state?.options.verbose === true;
		this.reporters = state?.options.reporters ?? [];
		this.bridge = new Bridge(this.reporters, this.hasBlob());
		this.warningCount = 0;
		const payloads = this.showsAll || this.reporters.some(({ needsPayloads }) => needsPayloads);
		const oneProcess = await oneProcessProject(specifications);
		for (const project of this.ctx.projects) {
			project.provide("testurio", { oneProcess: project === oneProcess, steps: false, payloads });
		}
	}

	/** The reporter "blob" writes everything into a file at the end, and the merged run needs the payloads */
	private hasBlob(): boolean {
		return this.ctx.config.reporters.some((one) => (Array.isArray(one) ? one[0] : one) === "blob");
	}

	override onTestCaseReady(test: TestCase): void {
		super.onTestCaseReady(test);
		this.bridge.testStarted(test);
	}

	override onTestCaseResult(test: TestCase): void {
		super.onTestCaseResult(test);
		if (!homeOf(test)) return;
		if (this.showsAll || test.result().state === "failed") this.printSteps(sentResult(test)?.result.steps ?? []);
		this.warningCount += warningsOf(test).size;
		this.bridge.testEnded(test);
	}

	override onTestSuiteResult(suite: TestSuite): void {
		super.onTestSuiteResult(suite);
		this.homeEnded(suite, `${suite.module.relativeModuleId} > ${suite.fullName}`);
	}

	override onTestModuleEnd(module: TestModule): void {
		super.onTestModuleEnd(module);
		this.homeEnded(module, module.relativeModuleId);
	}

	override async onTestRunEnd(...run: EndArguments): Promise<void> {
		const [modules, , reason] = run;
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
			this.log(`     ${signOf(step)} ${step.stepNumber} ${stepText(step)}`);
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

function signOf({ status, passed }: TestStepResult): string {
	switch (status ?? (passed ? "passed" : "failed")) {
		case "passed":
			return styleText("green", "✓");
		case "failed":
			return styleText("red", "✗");
		case "broken":
			return styleText("red", "!");
		case "skipped":
			return styleText("dim", "↓");
	}
}

/** The description, or what the step does: waitEvent "pong" on "client" */
function stepText({ type, description, messageType, componentName }: TestStepResult): string {
	if (description && description !== type) return description;
	return `${type}${messageType ? ` "${messageType}"` : ""}${componentName ? ` on "${componentName}"` : ""}`;
}

function oneLine(value: unknown): string {
	const text = safeStringify(value, { maxBytes: Number.POSITIVE_INFINITY });
	return shorten(JSON.stringify(JSON.parse(text)), PAYLOAD_LIMIT);
}
