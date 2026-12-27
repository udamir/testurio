/**
 * What the worker with the tests and the reporter in the main process tell each other. Nothing here uses the code of
 * Vitest: both sides load this file.
 */

import type { TestCaseResult, TestFailure, TestStepResult, TestStepStart, TestWarning } from "testurio";
import { plainValue, redactPair, redactText } from "testurio/internal";
import type { TestArtifactBase } from "vitest";

/** From the reporter to the tests, by `provide()` */
export interface TesturioSettings {
	/** All test files that run in this project share one process, and no other project does the same */
	oneProcess: boolean;
	/** Send the steps of a test while it runs */
	steps: boolean;
	/** Send the payloads with the steps of a result */
	payloads: boolean;
}

/** From `testurio run` to the tests, by `provide()` */
export interface CommandSettings {
	/** Limit for one test case (ms). Wins over the scenario */
	timeout?: number;
	/** Limit for the test cases of a scenario without one */
	defaultTimeout?: number;
	failOnWarnings: boolean;
	/** The chosen reporter of Vitest does not show the warnings of tests that pass */
	printsWarnings: boolean;
	/** For kept-log.ts */
	keptLog: string;
	/** In watch mode nobody reads the errors of the log */
	printsKeptErrors: boolean;
}

/** An error as plain values */
export interface ErrorMessage {
	name: string;
	message: string;
	stack?: string;
}

/** `meta` of a test, and of the describe() or file with the scenario */
export interface ScenarioMeta {
	/** Name of the scenario */
	scenario: string;
	/** The process that runs the file. Set on the describe() or file when the steps are sent */
	pid?: number;
	/** Set on the describe() or file when the scenario has stopped */
	end?: ScenarioEnd;
}

export interface ScenarioEnd {
	startTime: number;
	endTime: number;
	warnings: TestWarning[];
	/** Text of all errors outside of the test cases */
	error?: string;
	stackTrace?: string;
	/** Errors of stop() and of the stop of components */
	stopErrors: ErrorMessage[];
}

/** A step as it starts or ends, without its payloads */
export type StepMessage = TestStepStart & Partial<Pick<TestStepResult, "status" | "duration" | "error">>;

/** Of a running test. All steps of a try come before its result. */
export interface StepArtifact extends TestArtifactBase {
	type: "testurio:step";
	/** Number of the try, from 1 */
	attempt: number;
	/** Those that have started or ended since the last message. A step without `status` runs */
	steps: StepMessage[];
}

/** The end of a try */
export interface ResultArtifact extends TestArtifactBase {
	type: "testurio:result";
	/** Number of the try, from 1 */
	attempt: number;
	/** Start of the scenario */
	startTime: number;
	/** Why its components or init() did not start */
	startErrors: ErrorMessage[];
	result: ResultMessage;
}

/** Without the error object, which only the worker has */
export type ResultMessage = Omit<TestCaseResult, "failure"> & { failure?: Omit<TestFailure, "error"> };

declare module "vitest" {
	interface ProvidedContext {
		/** Missing without the reporter of testurio */
		testurio?: TesturioSettings;
		/** Missing without `testurio run` */
		testurioCommand?: CommandSettings;
	}
	interface TaskMeta {
		testurio?: ScenarioMeta;
	}
	interface TestArtifactRegistry {
		testurio: StepArtifact | ResultArtifact;
	}
}

/**
 * A copy that can be sent to another process, without secrets. Bytes, dates, Map, Set and Error stay what they are,
 * objects of a class look as in JSON.
 */
export function plainCopy<T>(value: T): T;
// Nothing can prove the first signature: the user declares fields of `metadata`, and toJSON() may give anything
export function plainCopy(value: unknown): unknown {
	return plainValue(value);
}

/** Texts of the warnings that the error does not show already, as it does with `failOnWarnings` */
export function hiddenWarnings(warnings: readonly TestWarning[], error: string | undefined): string[] {
	return warnings.map(({ message }) => redactText(message)).filter((text) => !error?.includes(text));
}

export function errorMessage({ name, message, stack }: Error): ErrorMessage {
	return plainCopy({ name, message, stack });
}

/** An error again, for reporters */
export function errorFrom({ name, message, stack }: ErrorMessage): Error {
	return Object.assign(new Error(message), { name, stack });
}

export function stepMessage(step: StepMessage): StepMessage {
	const { stepNumber, type, description, componentName, messageType, startTime, status, duration, error } = step;
	return plainCopy({
		stepNumber,
		type,
		description,
		componentName,
		messageType,
		startTime,
		status,
		duration,
		error,
	});
}

/** @param payloads - Whether the reporter reads what the steps have sent and received */
export function resultMessage(result: TestCaseResult, payloads: boolean): ResultMessage {
	const { failure, steps, ...rest } = result;
	return {
		...plainCopy(rest),
		failure: failure && failureMessage(failure),
		steps: steps.map((step) => copyStep(step, payloads)),
	};
}

/** For an artifact that Vitest keeps until the end of the run */
export function withoutPayloads(result: ResultMessage): ResultMessage {
	const steps = result.steps.map((step) => ({ ...step, metadata: undefined, assertions: undefined }));
	return { ...result, steps };
}

function failureMessage({ error: _error, expected, actual, ...rest }: TestFailure): ResultMessage["failure"] {
	// They stay as redactPair() has hidden them: it marks a secret that is not the expected one
	return { ...plainCopy(rest), ...copyPair(expected, actual) };
}

function copyPair(expected: unknown, actual: unknown): { expected?: unknown; actual?: unknown } {
	const pair = redactPair(expected, actual);
	return { expected: plainCopy(pair.expected), actual: plainCopy(pair.actual) };
}

function copyStep({ metadata, assertions, ...rest }: TestStepResult, payloads: boolean): TestStepResult {
	return {
		...plainCopy(rest),
		metadata: payloads ? plainCopy(metadata) : undefined,
		assertions: assertions?.map(({ expected, actual, ...assertion }) => ({
			...plainCopy(assertion),
			...(payloads || !assertion.passed ? copyPair(expected, actual) : {}),
		})),
	};
}
