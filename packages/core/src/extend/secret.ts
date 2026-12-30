/** What is shown in place of a secret value, and of texts that may repeat it */

import { describeIssues } from "../components/base/payload-validation";
import type { Step } from "../components/base/step.types";
import { functionOf, thrownAt } from "../components/base/user-function";
import { stepLabel } from "../components/base/wait-message";
import { isObject } from "../errors/checks";
import { createError } from "../errors/create-error";
import { isSecretField, plainValue, redactPair, redactText } from "../errors/redact";
import {
	AssertionFailedError,
	CodecError,
	RetryTimeoutError,
	setMessage,
	TesturioError,
	ValidationError,
} from "../errors/testurio-error";
import { isFailedCheck } from "../execution/test-failure";
import { bareError, define, HIDDEN, read, withoutSecrets } from "./hide";

export const REASON = "The value is secret, so this text is not shown.";

/**
 * What the test may see of what a module has thrown. The object of the module stays as it is: when there is something to
 * hide, the test gets a copy.
 *
 * @param step - That has it, when its value is secret. Then the text of the module is told, but no text of a check, of a
 *   schema or of a function of the test, and nothing that the error carries
 * @param message - Of the error, before a first test case has written its place into it
 */
export function shownError(error: unknown, step?: Step, message?: string): unknown {
	if (!step) return withoutNames(error);
	if (typeof error === "string") return redactText(error);
	if (!(error instanceof Error)) return new Error(REASON);
	if (error instanceof RetryTimeoutError || error instanceof ValidationError || isFailedCheck(error))
		return withoutText(error, step, "check");
	if (error instanceof TesturioError && error.details.isHidden) return error;
	// Its text and its details repeat the data
	if (error instanceof CodecError)
		return createError(error.operation === "encode" ? "ERR_ENCODE" : "ERR_DECODE", {
			codec: error.codecName,
			reason: REASON,
			isHidden: true,
		});
	// testurio reads its details
	const copy = bareError(error, error instanceof TesturioError ? ["details"] : []);
	if (message !== undefined) setMessage(copy, redactText(message));
	return copy;
}

/** Every field with the name of a secret is hidden, also in the values that a check has compared. The same object when there is none */
export function withoutNames(error: unknown): unknown {
	if (error instanceof ValidationError) return withoutLibraryTexts(error) ?? withoutSecrets(error);
	const copy = withoutSecrets(error);
	if (copy === error || !(error instanceof Error) || !(copy instanceof Error)) return copy;
	// So that a report shows where they differ
	const pair = redactPair(read(error, "expected"), read(error, "actual"));
	for (const field of ["expected", "actual"] as const)
		if (Object.hasOwn(copy, field)) define(copy, field, plainValue(pair[field]), true);
	return copy;
}

/** The issues say what the schema library says, so its own text is not told a second time. What it says of a secret may repeat it */
function withoutLibraryTexts(error: ValidationError): Error | undefined {
	const { cause, details } = error;
	const issues: unknown = isObject(cause) ? cause.issues : undefined;
	if (!Array.isArray(issues) || issues.length === 0) return undefined;
	const isSecret = (path: unknown) =>
		Array.isArray(path) && path.some((item) => isSecretField({}, String(isObject(item) ? item.key : item)));
	const hidden = issues.map((issue: unknown) =>
		isObject(issue) && isSecret(issue.path) ? { path: issue.path, message: `${HIDDEN} (the value is secret)` } : issue
	);
	return createError("ERR_VALIDATION", { ...details, issues: describeIssues({ issues: hidden }) });
}

/** The same kind of error without its text, its values and its cause */
export function withoutText(error: unknown, step: Step, name: string, description?: string): Error {
	const details = { isHidden: true, sourceLocation: thrownAt(error) };
	if (error instanceof TesturioError && error.details.isHidden) return error;
	if (error instanceof RetryTimeoutError) {
		const target = `${step.component.kind}.${stepLabel(step)}`;
		return new RetryTimeoutError(error.attempts, error.elapsedMs, HIDDEN, undefined, target);
	}
	if (error instanceof ValidationError) {
		const { componentName: component, operationId: operation, direction } = error;
		return createError("ERR_VALIDATION", {
			...details,
			kind: "Validation",
			component,
			componentType: step.component.kind,
			operation,
			direction,
			issues: REASON,
			actual: HIDDEN,
		});
	}
	if (isFailedCheck(error)) {
		const { sourceLocation } = error instanceof AssertionFailedError ? error : {};
		return new AssertionFailedError(`Assertion failed${description ? `: ${description}` : ""}\n  ${REASON}`, {
			code: "ERR_ASSERTION",
			details,
			sourceLocation,
		});
	}
	return createError("ERR_HANDLER_THREW", {
		...functionOf(step, name),
		...details,
		reason: REASON,
		errorName: "Error",
	});
}
