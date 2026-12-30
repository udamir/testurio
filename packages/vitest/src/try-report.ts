/**
 * What one try of a test tells the reporter in the main process, and its warnings.
 */

import { relative } from "node:path";
import type { ResultAttachment, TestCase, TestCaseResult } from "testurio";
import { createWarning, type SessionRunOptions, toError } from "testurio/internal";
import { StepSender } from "./live/step-sender";
import {
	type ErrorMessage,
	hiddenWarnings,
	type ResultArtifact,
	resultMessage,
	type StepArtifact,
	type StepMessage,
	stepMessage,
	type TesturioSettings,
} from "./messages";
import {
	annotate,
	currentAttempt,
	printsWarnings,
	reporterSettings,
	sendArtifact,
	type TestContext,
} from "./vitest-api";

/** Only the first one is told: the others have the same reason */
let hasFailed = false;

function warnOnce(cause: unknown): void {
	if (hasFailed) return;
	hasFailed = true;
	const { message: reason } = toError(cause);
	const details = { reporter: "TesturioReporter", method: "recordArtifact", reason };
	console.warn(createWarning("WARN_REPORTER_FAILED", details).message);
}

/** What a test case needs of the test in Vitest that runs it */
export interface TryContext {
	signal: AbortSignal;
	report: TryReport;
}

/** Of a scenario */
export interface ScenarioStart {
	startTime: number;
	/** Why its components or init() did not start */
	errors: ErrorMessage[];
}

export interface TryOptions {
	/** Texts that earlier tries have shown */
	shown: Set<string>;
	/** Lines of a stack, for the place of a warning */
	places: ReadonlyArray<string | undefined>;
}

export class TryReport {
	private readonly settings: TesturioSettings | undefined = reporterSettings();
	private readonly attempt: number;
	private readonly results: TestCaseResult[] = [];
	private readonly sending: Promise<void>[] = [];
	private readonly steps = new StepSender((steps) => {
		this.send(() => ({ type: "testurio:step", attempt: this.attempt, steps: steps.map(stepMessage) }));
	});

	constructor(
		private readonly context: Pick<TestContext, "annotate" | "task">,
		private readonly options: TryOptions
	) {
		// Now, because Vitest may count a try as ended before its result is sent
		this.attempt = currentAttempt(context.task);
	}

	/** Callbacks for the session: they belong to this try, whatever the names are */
	get callbacks(): Pick<SessionRunOptions, "onStepStart" | "onStepComplete"> {
		if (!this.settings?.steps) return {};
		// The steps of an earlier member of a flow come before
		const offset = this.results.reduce((sum, { steps }) => sum + steps.length, 0);
		const add = (step: StepMessage) => this.steps.add({ ...step, stepNumber: step.stepNumber + offset });
		return { onStepStart: add, onStepComplete: add };
	}

	/** More than one when a filter has left out the test cases before this one */
	add(result: TestCaseResult): void {
		this.results.push(result);
	}

	/**
	 * Sends the result and shows the warnings. Never rejects.
	 *
	 * @param error - Why an earlier member of a flow has failed the test
	 */
	async end(testCase: TestCase, start: ScenarioStart, error?: Error): Promise<void> {
		const { settings } = this;
		this.steps.stop();
		const result = joinResults(testCase, this.results, error);
		if (!result) return;
		if (settings) {
			const create = (payloads: boolean): ResultArtifact => ({
				type: "testurio:result",
				attempt: this.attempt,
				startTime: start.startTime,
				startErrors: start.errors,
				result: resultMessage(result, payloads),
			});
			if (settings.payloads) {
				// Better the result alone than nothing, for example when the payloads are too big
				this.send(
					() => create(true),
					() => create(false)
				);
			} else {
				this.send(() => create(false));
			}
		}
		for (const file of result.attachments ?? []) await this.attach(file);
		for (const text of hiddenWarnings(result.warnings, result.error)) await this.warn(text);
		await Promise.all(this.sending);
	}

	/** @param tries - The next one only when the one before did not arrive */
	private send(...tries: Array<() => StepArtifact | ResultArtifact>): void {
		const send = async () => {
			for (const create of tries) {
				try {
					return await sendArtifact(this.context.task, create());
				} catch (error) {
					warnOnce(error);
				}
			}
		};
		this.sending.push(send());
	}

	private async attach({ name, contentType, path }: ResultAttachment): Promise<void> {
		const text = `${name}: ${relative(process.cwd(), path)}`;
		try {
			await annotate(this.context, text, this.options.places, { type: "file", file: { path, contentType } });
		} catch {
			// As in warn(): the path is all that is left to show
			console.warn(text);
		}
	}

	private async warn(text: string): Promise<void> {
		const { shown, places } = this.options;
		if (shown.has(text)) return;
		shown.add(text);
		let isShown = !printsWarnings();
		try {
			await annotate(this.context, text, places);
		} catch {
			// Vitest has given up the test already, for example after a failed expect.soft()
			isShown = false;
		}
		// The default reporter shows annotations of failed tests only
		if (!isShown) console.warn(text);
	}
}

/** One result for all that has run in the test */
function joinResults(
	testCase: TestCase,
	results: readonly TestCaseResult[],
	error: Error | undefined
): TestCaseResult | undefined {
	const last = results.at(-1);
	if (!last || (results.length === 1 && last.name === testCase.name)) return last;
	const sum = (count: (result: TestCaseResult) => number) => results.reduce((total, one) => total + count(one), 0);
	const steps = results.flatMap((one) => one.steps);
	const stepsBefore = steps.length - last.steps.length;
	const { failure } = last;
	const [{ startTime }] = results;
	const attachments = results.flatMap((one) => one.attachments ?? []);
	return {
		...last,
		name: testCase.name,
		testCaseMetadata: testCase.getMetadata(),
		startTime,
		duration: last.endTime - startTime,
		steps: steps.map((step, index) => ({ ...step, stepNumber: index + 1 })),
		passedSteps: sum((one) => one.passedSteps),
		failedSteps: sum((one) => one.failedSteps),
		skippedSteps: sum((one) => one.skippedSteps),
		totalSteps: sum((one) => one.totalSteps),
		error: last.error && (error?.message ?? last.error),
		failure: failure?.step ? { ...failure, step: failure.step + stepsBefore } : failure,
		warnings: results.flatMap((one) => one.warnings),
		...(attachments.length > 0 ? { attachments } : {}),
	};
}
