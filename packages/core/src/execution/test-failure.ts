/**
 * Turns errors into what a result tells about them.
 */

import type { Component } from "../components/base/base.types";
import { formatSourceFrame } from "../components/base/expect/source-frame";
import { thrownAt } from "../components/base/user-function";
import { isObject } from "../errors/checks";
import { createError } from "../errors/create-error";
import { addPlace, type TestPlace } from "../errors/place";
import { redactText } from "../errors/redact";
import { shorten } from "../errors/shorten";
import { AssertionFailedError, TesturioError, ValidationError } from "../errors/testurio-error";
import { toError } from "../utils";
import type { TestFailure } from "./execution.types";

/** How many causes of an error are told */
const MAX_CAUSES = 5;
const MAX_CAUSE_LENGTH = 500;
/** How addPlace() starts its line */
const PLACE_LINE = "\n  At: ";

export interface DescribedError {
	failure: TestFailure;
	/** `failure.error`, or an Error with its text when something else was thrown */
	error: Error;
	/** Message with causes and place */
	text: string;
}

/** Anything can be thrown, also an object whose fields throw when they are read */
function read(source: unknown, field: string): unknown {
	try {
		return Reflect.get(Object(source), field);
	} catch {
		return undefined;
	}
}

function asError(reason: unknown): Error {
	try {
		const error = toError(reason);
		if (typeof error.message === "string") return error;
	} catch {
		// Without a readable text
	}
	return new Error("Error without a message", { cause: reason });
}

/** Assertion libraries agree on the name. Jest and Playwright throw a plain Error with the result of the matcher */
export function isFailedCheck(error: unknown): boolean {
	if (error instanceof AssertionFailedError || error instanceof ValidationError) return true;
	if (!(error instanceof Error)) return false;
	return read(error, "name") === "AssertionError" || isObject(read(error, "matcherResult"));
}

export function describeError(reason: unknown, place: TestPlace = {}): DescribedError {
	const sourceLocation =
		reason instanceof AssertionFailedError && reason.sourceLocation
			? formatSourceFrame(reason.sourceLocation)
			: (thrownAt(reason) ?? place.sourceLocation);
	const error = addPlace(asError(reason), { ...place, sourceLocation });
	const failure: TestFailure = {
		status: isFailedCheck(reason) ? "failed" : "broken",
		label: reason instanceof Error ? String(read(reason, "name") ?? "Error") : typeof reason,
		error: reason,
		...(reason instanceof TesturioError && { code: reason.code }),
		...(place.step !== undefined && { step: place.step }),
		...(place.component !== undefined && { component: place.component }),
		...(sourceLocation !== undefined && { sourceLocation }),
	};
	for (const field of ["expected", "actual"] as const) {
		if (typeof reason === "object" && reason !== null && field in reason) failure[field] = read(reason, field);
	}
	return { failure, error, text: errorText(error) };
}

/** For results: the message, what caused the error unless the message tells it, and the place in the last line */
export function errorText(error: Error): string {
	const at = error.message.lastIndexOf(PLACE_LINE);
	const [message, place] = at < 0 ? [error.message, ""] : [error.message.slice(0, at), error.message.slice(at)];
	let text = message;
	for (const cause of causesOf(error)) {
		if (cause && !text.includes(cause)) text += `\n  Caused by: ${cause}`;
	}
	return text + place;
}

function causesOf(error: Error): string[] {
	const seen = new Set<unknown>([error]);
	const texts: string[] = [];
	let cause = read(error, "cause");
	while (cause !== undefined && cause !== null && texts.length < MAX_CAUSES && !seen.has(cause)) {
		seen.add(cause);
		texts.push(shorten(redactText(causeText(cause)), MAX_CAUSE_LENGTH));
		cause = read(cause, "cause");
	}
	return texts;
}

function causeText(cause: unknown): string {
	// Node leaves the message of an AggregateError empty when a host has more than one address
	if (cause instanceof AggregateError && !cause.message) return cause.errors.map(causeText).join("; ");
	return asError(cause).message;
}

/** Message without the line about the place */
export function plainMessage(error: Error): string {
	return error.message.split(PLACE_LINE)[0];
}

/** The different texts, one below the other */
export function joinTexts(texts: readonly string[]): string {
	return [...new Set(texts)].join("\n");
}

/** ERR_COMPONENT_STOP for what the stop of a component has thrown */
export function stopError(component: Component, cause: unknown): TesturioError {
	const { error } = describeError(cause);
	if (error instanceof TesturioError && error.code === "ERR_COMPONENT_STOP") return error;
	const details = { component: component.name, componentType: component.kind, reason: asReason(error) };
	return createError("ERR_COMPONENT_STOP", details, { cause });
}

/** The text ends with a full stop already */
export function asReason(error: Error): string {
	return plainMessage(error).replace(/\.$/, "");
}
