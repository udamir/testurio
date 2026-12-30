/**
 * Runs the predicate of assert(). One rule for every component: undefined and truthy values pass,
 * everything else fails, and so does a predicate that throws.
 */

import { createError } from "../../errors/create-error";
import { describeValue } from "../../errors/shorten";
import { AssertionFailedError } from "../../errors/testurio-error";
import type { AssertionResult } from "../../execution/execution.types";
import { withoutText } from "../../extend/secret";
import { recordAssertion } from "./assertion-recording";
import { captureSourceFrame, formatSourceFrame, type SourceFrame } from "./expect/source-frame";
import type { Handler, Step } from "./step.types";
import { callUser, functionOf, thrownAt } from "./user-function";

/** Where each assert() was called. V8 makes the text of a stack only when it is read. */
const declarations = new WeakMap<Handler, { stack?: string }>();

/** Remember the call that declares an assertion; frames above `caller` are left out */
export function noteDeclaration(handler: Handler, caller: (...args: never[]) => unknown): void {
	const declaration: { stack?: string } = {};
	Error.captureStackTrace(declaration, caller);
	declarations.set(handler, declaration);
}

function declaredAt(handler: Handler): SourceFrame | undefined {
	const stack = declarations.get(handler)?.stack;
	return stack ? captureSourceFrame(undefined, stack) : undefined;
}

/**
 * Run an assertion and record its result on the step. A failure throws, and so does an error of the
 * predicate: see `callUser()`.
 */
export async function runAssertion(step: Step, handler: Handler, value: unknown, isSecret = false): Promise<void> {
	const { description } = handler;
	const { predicate } = handler.params as { predicate: (value: unknown) => unknown };
	try {
		const returned = await callUser(() => predicate(value), functionOf(step, "assert"));
		if (returned !== undefined && !returned) {
			throw failedAssertion(handler, returned, value);
		}
	} catch (reason) {
		const error = isSecret ? withoutText(reason, step, "assert", description) : reason;
		recordAssertion(step, { passed: false, description, ...describeFailure(error, declaredAt(handler)) });
		throw error;
	}
	recordAssertion(step, { passed: true, description });
}

function failedAssertion(handler: Handler, returned: unknown, actual: unknown): AssertionFailedError {
	const sourceLocation = declaredAt(handler);
	const details = {
		description: handler.description,
		returned: describeValue(returned),
		actual: describeValue(actual),
		sourceLocation: sourceLocation && formatSourceFrame(sourceLocation),
	};
	const { message, code } = createError("ERR_ASSERTION", details);
	return new AssertionFailedError(message, { code, details, actual, sourceLocation });
}

function describeFailure(error: unknown, declared: SourceFrame | undefined): Partial<AssertionResult> {
	const own = error instanceof AssertionFailedError ? error.sourceLocation : undefined;
	const location = own ?? declared;
	const result: Partial<AssertionResult> = {
		error: error instanceof Error ? error.message : String(error),
		sourceLocation: thrownAt(error) ?? (location && formatSourceFrame(location)),
	};
	if (typeof error !== "object" || error === null) return result;
	// Every known assertion library uses these two names
	if ("expected" in error) result.expected = error.expected;
	if ("actual" in error) result.actual = error.actual;
	return result;
}
