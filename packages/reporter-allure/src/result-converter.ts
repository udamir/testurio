/**
 * Result Converter
 *
 * Functions to convert Testurio test results to Allure format. Only attached files are read, all else is in the result.
 */

import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import {
	type StepResult as AllureStepResult,
	type TestResult as AllureTestResult,
	type Attachment,
	ContentType,
	type FixtureResult,
	type Label,
	LabelName,
	type Link,
	LinkType,
	type Parameter,
	Stage,
	Status,
	type StatusDetails,
	type TestResultContainer,
} from "allure-js-commons";
import type {
	EventRef,
	ResultAttachment,
	TestCaseMetadata,
	TestCaseResult,
	TestResult,
	TestStepResult,
} from "testurio";
import { isSecretField, redactText, redactValue, safeStringify, toError } from "testurio/internal";
import type { AllureReporterOptions } from "./types";
import type { AllureWriter } from "./writers/writer";

/**
 * Generate MD5 hash for historyId/testCaseId
 */
function md5(input: string): string {
	return createHash("md5").update(input).digest("hex");
}

/**
 * Convert the status of a test case or a step: "failed" is a check that did not pass, "broken" every other error
 */
export function convertStatus({ passed, status }: Pick<TestStepResult, "passed" | "status">): Status {
	if (passed) return Status.PASSED;
	if (status === "failed") return Status.FAILED;
	return status === "skipped" ? Status.SKIPPED : Status.BROKEN;
}

/**
 * Convert error information to StatusDetails
 */
export function convertStatusDetails(error?: string, stackTrace?: string): StatusDetails | undefined {
	if (!error && !stackTrace) {
		return undefined;
	}
	return {
		message: error,
		trace: stackTrace,
	};
}

/**
 * Convert TestCaseMetadata to Allure labels
 */
export function convertMetadataToLabels(
	metadata: TestCaseMetadata | undefined,
	options: AllureReporterOptions
): Label[] {
	const labels: Label[] = [];

	// Always include framework and language labels
	labels.push({ name: LabelName.FRAMEWORK, value: "testurio" });
	labels.push({ name: LabelName.LANGUAGE, value: "typescript" });

	// Add default labels from options
	if (options.labels) {
		labels.push(...options.labels);
	}

	// Map metadata to labels
	if (metadata) {
		if (metadata.id) {
			labels.push({ name: LabelName.ALLURE_ID, value: metadata.id });
		}

		if (metadata.epic) {
			labels.push({ name: LabelName.EPIC, value: metadata.epic });
		} else if (options.defaultEpic) {
			labels.push({ name: LabelName.EPIC, value: options.defaultEpic });
		}

		if (metadata.feature) {
			labels.push({ name: LabelName.FEATURE, value: metadata.feature });
		} else if (options.defaultFeature) {
			labels.push({ name: LabelName.FEATURE, value: options.defaultFeature });
		}

		if (metadata.story) {
			labels.push({ name: LabelName.STORY, value: metadata.story });
		}

		if (metadata.severity) {
			labels.push({ name: LabelName.SEVERITY, value: metadata.severity });
		}

		// Add tags as individual label entries
		if (metadata.tags) {
			for (const tag of metadata.tags) {
				labels.push({ name: LabelName.TAG, value: tag });
			}
		}

		// Add custom labels
		if (metadata.labels) {
			for (const [name, value] of Object.entries(metadata.labels)) {
				labels.push({ name, value });
			}
		}
	} else {
		// Apply defaults when no metadata
		if (options.defaultEpic) {
			labels.push({ name: LabelName.EPIC, value: options.defaultEpic });
		}
		if (options.defaultFeature) {
			labels.push({ name: LabelName.FEATURE, value: options.defaultFeature });
		}
	}

	return labels;
}

/**
 * Convert TestCaseMetadata to Allure links
 */
export function convertMetadataToLinks(metadata: TestCaseMetadata | undefined, options: AllureReporterOptions): Link[] {
	const links: Link[] = [];

	if (!metadata) {
		return links;
	}

	// Create TMS link from id
	if (metadata.id && options.tmsUrlPattern) {
		const url = options.tmsUrlPattern.replace("{id}", metadata.id);
		links.push({
			name: metadata.id,
			url,
			type: LinkType.TMS,
		});
	}

	// Create issue links
	if (metadata.issues && options.issueUrlPattern) {
		for (const issue of metadata.issues) {
			const url = options.issueUrlPattern.replace("{id}", issue);
			links.push({
				name: issue,
				url,
				type: LinkType.ISSUE,
			});
		}
	}

	return links;
}

/**
 * Extract payload(s) from step metadata.
 *
 * Returns an object containing **every** recognized payload key present on
 * `metadata` — components may stamp both `request` and `response` on the same
 * step (e.g. a Server hook step receives a request and produces a mock
 * response), and both should be surfaced. Recognized keys are looked up in a
 * stable order so the produced parameter / attachment list is deterministic.
 *
 * Returns `undefined` when none of the recognized keys are present.
 */
function extractPayload(metadata: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
	if (!metadata) {
		return undefined;
	}
	// Look for common payload keys
	const payloadKeys = ["request", "response", "message", "payload", "data", "body"];
	const result: Record<string, unknown> = {};
	for (const key of payloadKeys) {
		if (metadata[key] !== undefined) {
			result[key] = metadata[key];
		}
	}
	return Object.keys(result).length > 0 ? result : undefined;
}

interface AttachmentContent {
	content: Buffer;
	extension: string;
	type: string;
}

/** Any payload as the content of a file, without secrets. Never throws. */
function convertPayload(value: unknown): AttachmentContent {
	if (typeof value === "string") {
		return { content: Buffer.from(redactText(value), "utf-8"), extension: "txt", type: ContentType.TEXT };
	}
	if (value instanceof Uint8Array) {
		// latin1 has one character for each byte, so all bytes but those of a secret stay the same
		const text = Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("latin1");
		const content = Buffer.from(redactText(text), "latin1");
		return { content, extension: "bin", type: "application/octet-stream" };
	}
	const json = safeStringify(value, { maxBytes: Number.POSITIVE_INFINITY, hide: isSecretField, redact: redactText });
	return { content: Buffer.from(json, "utf-8"), extension: "json", type: ContentType.JSON };
}

/** Copies a file of the result into the report */
function convertAttachment({ name, contentType, path }: ResultAttachment, writer: AllureWriter): Attachment {
	let content: Buffer;
	try {
		content = readFileSync(path);
	} catch (error) {
		// Where people look for the file they find what has happened to it
		const source = writer.writeAttachment("missing.txt", Buffer.from(whyMissing(path, error)), ContentType.TEXT);
		return { name, type: ContentType.TEXT, source };
	}
	return { name, type: contentType, source: writer.writeAttachment(basename(path), content, contentType) };
}

function whyMissing(path: string, error: unknown): string {
	const isRemoved = error instanceof Error && "code" in error && error.code === "ENOENT";
	if (isRemoved) return `This file was removed before the report was written: ${path}`;
	return `This file could not be read when the report was written: ${path}\n${toError(error).message}`;
}

/**
 * Convert TestStepResult to Allure StepResult.
 *
 * - Every payload of the step (request, response, message, ...) becomes an attachment when
 *   `includePayloads` is set.
 * - Every assertion becomes a nested step with its own status.
 */
export function convertStep(
	step: TestStepResult,
	stepIndex: number,
	options: AllureReporterOptions,
	writer?: AllureWriter
): AllureStepResult {
	const parameters: Parameter[] = [];
	const attachments: Attachment[] = [];

	// Add component as parameter if present
	if (step.componentName) {
		parameters.push({
			name: "component",
			value: step.componentName,
		});
	}

	const payload = extractPayload(step.metadata);
	if (payload && options.includePayloads && writer) {
		for (const [name, value] of Object.entries(payload)) {
			const { content, extension, type } = convertPayload(value);
			const source = writer.writeAttachment(`step-${stepIndex}-${name}.${extension}`, content, type);
			attachments.push({ name, source, type });
		}
	}

	// The check that threw another error is the one that broke the step
	const failedStatus = step.status === "broken" ? Status.BROKEN : Status.FAILED;
	const nestedAssertionSteps: AllureStepResult[] = (step.assertions ?? []).map((a, i) => ({
		name: a.description ?? `Assertion ${i + 1}`,
		status: a.passed ? Status.PASSED : failedStatus,
		statusDetails: a.passed ? { message: undefined } : { message: a.error, trace: undefined },
		stage: Stage.FINISHED,
		steps: [],
		attachments: [],
		parameters: [],
	}));

	return {
		name: `Step ${step.stepNumber}: ${step.type} - ${step.description}`,
		status: convertStatus(step),
		statusDetails: convertStatusDetails(step.error, step.stackTrace) ?? { message: undefined },
		stage: Stage.FINISHED,
		start: step.startTime,
		stop: step.endTime,
		steps: nestedAssertionSteps,
		attachments,
		parameters,
	};
}

/** What tells test cases with the same name apart */
export interface TestCaseOrigin {
	/** Name of the scenario, with its test file when that is known */
	scenario?: string;
	/** What is the same in every run, when it is known */
	key?: string;
	/** Number of test cases with this name that started before in the same run (default: 0) */
	index?: number;
}

/** The description of the user, and what is suspicious although the test case passed */
function describeTestCase({ testCaseMetadata, warnings }: TestCaseResult): string | undefined {
	const description = testCaseMetadata?.description;
	if (warnings.length === 0) return description;
	const list = warnings.map(({ message }) => `- ${message}`).join("\n");
	return `${description ? `${description}\n\n` : ""}Warnings:\n\n${list}`;
}

/**
 * Convert TestCaseResult to Allure TestResult. Its texts hold no secrets.
 */
export function convertTestCase(
	testCase: TestCaseResult,
	options: AllureReporterOptions,
	writer?: AllureWriter,
	{ scenario, key, index = 0 }: TestCaseOrigin = {}
): AllureTestResult {
	const { name, testCaseMetadata: metadata } = testCase;
	// Without a key as in 0.9: Allure finds the history of the results by it
	const id = md5(key ?? JSON.stringify([scenario, name, index]));

	const result: AllureTestResult = {
		uuid: randomUUID(),
		historyId: id,
		testCaseId: id,
		name,
		fullName: [scenario, name].filter((part) => part !== undefined).join(": "),
		description: describeTestCase(testCase),
		status: convertStatus(testCase),
		statusDetails: convertStatusDetails(testCase.error, testCase.stackTrace) ?? { message: undefined },
		stage: Stage.FINISHED,
		start: testCase.startTime,
		stop: testCase.endTime,
		steps: testCase.steps.map((step, stepIndex) => convertStep(step, stepIndex, options, writer)),
		labels: convertMetadataToLabels(metadata, options),
		links: convertMetadataToLinks(metadata, options),
		attachments: writer ? (testCase.attachments ?? []).map((file) => convertAttachment(file, writer)) : [],
		parameters: [],
	};
	return redactValue(result) as AllureTestResult;
}

/** The text of the run without the errors of its test cases: a failed start is in both */
function ownError({ error, testCases }: TestResult): string {
	let text = `\n${error ?? ""}\n`;
	for (const testCase of testCases) {
		if (testCase.error) text = text.replaceAll(`\n${testCase.error}\n`, () => "\n");
	}
	return text.trim();
}

/**
 * A result for what failed outside of the test cases, for example stop() or a test file that did not load. Without it
 * the report of a failed run could be green. Undefined when the test cases show everything.
 */
export function convertFailedRun(
	run: TestResult & Partial<EventRef>,
	options: AllureReporterOptions
): AllureTestResult | undefined {
	const { name, startTime, endTime, duration } = run;
	const error = ownError(run) || undefined;
	if (run.passed || (!error && run.failedTests > 0)) return undefined;
	// It belongs to the first error
	const stackTrace = error === run.error ? run.stackTrace : undefined;
	const { id, file } = run.scenario ?? {};
	const counts = { passedSteps: 0, failedSteps: 0, skippedSteps: 0, totalSteps: 0 };
	const texts = { name: name || (id ?? "Test run"), error, stackTrace, warnings: [] };
	const times = { startTime, endTime, duration };
	return convertTestCase(
		{ testCaseId: "", status: "broken", passed: false, steps: [], ...texts, ...times, ...counts },
		options,
		undefined,
		// Only with a file the id is the same in every run. The name of such a run can be the file itself
		file === undefined ? {} : { key: id, scenario: file === name ? undefined : file }
	);
}

/**
 * Convert an error of the scenario stop() or of the stop of a component. The report shows it in the tear
 * down of every test case. Its texts hold no secrets.
 */
export function convertStopError(error: Error): FixtureResult {
	const time = Date.now();
	const result: FixtureResult = {
		name: "stop()",
		status: Status.BROKEN,
		statusDetails: { message: error.message, trace: error.stack },
		stage: Stage.FINISHED,
		start: time,
		stop: time,
		steps: [],
		attachments: [],
		parameters: [],
	};
	return redactValue(result) as FixtureResult;
}

/**
 * Convert TestResult to Allure TestResultContainer
 *
 * @param afters - What failed after the test cases
 */
export function convertToContainer(
	testResult: TestResult,
	testCaseUuids: string[],
	afters: FixtureResult[] = []
): TestResultContainer {
	const uuid = randomUUID();

	return {
		uuid,
		name: testResult.name,
		children: testCaseUuids,
		befores: [],
		afters,
	};
}
