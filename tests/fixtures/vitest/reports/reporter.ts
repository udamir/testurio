/**
 * The reporter of testurio with reporters that record what they get. The variables of the environment choose them.
 */

import { inspect } from "node:util";
import { AllureReporter } from "@testurio/reporter-allure";
import TesturioReporter from "@testurio/vitest/reporter";
import type { TestReporter, TestStepResult } from "testurio";
import type { TestCase, TestSpecification } from "vitest/node";
import { record } from "../lib";

const { ALLURE_DIR, NEEDS_PAYLOADS, STEPS, VERBOSE, WITH_FAILING } = process.env;

const tell = (event: string, data: object) => record(`${event} ${JSON.stringify(data)}`);

const recording: TestReporter = {
	name: "recording",
	needsPayloads: NEEDS_PAYLOADS === "1",
	onStart: ({ name, scenario }) => tell("onStart", { name, id: scenario.id, file: scenario.file }),
	onTestCaseStart: ({ name, scenario, testCase }) => tell("onTestCaseStart", { name, id: testCase.id, scenario }),
	onStepStart: ({ description, testCase }) => tell("onStepStart", { description, id: testCase.id }),
	onStepComplete: ({ description, status, metadata, testCase }) =>
		tell("onStepComplete", { description, status, metadata, seen: inspect(metadata, { depth: 9 }), id: testCase.id }),
	onTestCaseComplete: ({ testCaseId, name, status, error, steps, failure, warnings, scenario }) => {
		const isError = failure?.error instanceof Error;
		const failed = failure && { label: failure.label, step: failure.step, isError };
		tell("onTestCaseComplete", {
			id: testCaseId,
			name,
			status,
			error,
			steps: steps.map(({ stepNumber, status }) => `${stepNumber} ${status}`),
			failure: failed,
			warnings: warnings.length,
			scenario,
		});
	},
	onError: ({ name, message }, { scenario }) => tell("onError", { name, message, id: scenario.id }),
	onComplete: ({ name, passed, passedTests, failedTests, error, warnings, scenario }) =>
		tell("onComplete", { name, passed, passedTests, failedTests, error, warnings: warnings.length, id: scenario.id }),
};

const hasPayload = ({ metadata }: TestStepResult) => metadata !== undefined;

const failing: TestReporter = {
	name: "failing",
	onTestCaseStart: () => {
		throw new Error("no disk");
	},
};

/** Its first event never ends */
const hanging: TestReporter = { name: "hanging", onStart: () => new Promise(() => {}) };

const reporters = [recording];
if (WITH_FAILING) reporters.push(failing, hanging);
if (ALLURE_DIR) reporters.push(new AllureReporter({ resultsDir: ALLURE_DIR, includePayloads: "both" }));

export default class extends TesturioReporter {
	constructor() {
		super({ verbose: VERBOSE === "1", reporters });
	}

	/** As the live view does it */
	override async onTestRunStart(specifications: readonly TestSpecification[]): Promise<void> {
		await super.onTestRunStart(specifications);
		if (!STEPS) return;
		for (const project of this.ctx.projects) {
			const { testurio } = project.getProvidedContext();
			project.provide("testurio", { oneProcess: false, payloads: false, ...testurio, steps: true });
		}
	}

	override onTestCaseResult(test: TestCase): void {
		const artifacts = test.artifacts().flatMap((artifact) => {
			if (artifact.type === "testurio:step") {
				const { attempt, steps } = artifact;
				return steps.map(({ stepNumber, description, status = "runs" }) => {
					return `${attempt} step ${stepNumber} ${description} ${status}`;
				});
			}
			if (artifact.type !== "testurio:result") return [];
			const { attempt, result } = artifact;
			const withPayloads = result.steps.filter(({ metadata }) => metadata).length;
			return [`${attempt} result ${result.status} ${result.name} payloads ${withPayloads}`];
		});
		super.onTestCaseResult(test);
		// Of what Vitest keeps until the end of the run
		const kept = test.artifacts().filter((one) => one.type === "testurio:result" && one.result.steps.some(hasPayload));
		tell("artifacts", { test: `${test.module.relativeModuleId} > ${test.fullName}`, artifacts, kept: kept.length });
	}
}
