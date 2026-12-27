/**
 * Calls of functions that the user wrote.
 */

import { createError } from "../../errors/create-error";
import { describeValue } from "../../errors/shorten";
import { TesturioError } from "../../errors/testurio-error";
import { captureThrowFrame, formatSourceFrame } from "./expect/source-frame";
import type { Step } from "./step.types";
import { stepLabel } from "./wait-message";

export interface FunctionPlace {
	component: string;
	componentType?: string;
	/** For example transform of onResponse("getUser") */
	function: string;
}

/** The function `name` of a step */
export function functionOf(step: Step, name: string): FunctionPlace {
	const { component } = step;
	return { component: component.name, componentType: component.kind, function: `${name} of ${stepLabel(step)}` };
}

/**
 * Call a function of the user and wait for its result. Whatever it throws becomes ERR_HANDLER_THREW with
 * the value as its cause, except errors of testurio and of assertion libraries, which stay as they are.
 */
export async function callUser<T>(run: () => T | Promise<T>, place: FunctionPlace): Promise<T> {
	try {
		return await run();
	} catch (reason) {
		if (reason instanceof TesturioError || isAssertionError(reason)) throw reason;
		throw functionError(reason, place);
	}
}

/** Nothing but the call: its name in a stack tells that the error was made in a function of the user */
export function callHandler<T>(run: () => T): T {
	return run();
}

/** The same for what comes after an await. V8 follows a promise only when nothing else waits for it. */
export async function awaitHandler<T>(result: PromiseLike<T>): Promise<T> {
	return await result;
}

/** Where a function of the user has thrown this error, when its stack tells that */
export function thrownAt(error: unknown): string | undefined {
	if (error instanceof TesturioError) {
		const { sourceLocation } = error.code === "ERR_HANDLER_THREW" ? error.details : {};
		return typeof sourceLocation === "string" ? sourceLocation : undefined;
	}
	return isAssertionError(error) ? placeOf(readThrown(error)) : undefined;
}

function placeOf({ text, stack }: { text: string; stack?: string }): string | undefined {
	// A text may contain the lines of another stack
	const frame = stack && captureThrowFrame(stack.replace(text, ""));
	return frame ? formatSourceFrame(frame) : undefined;
}

/** ERR_HANDLER_THREW for any thrown value. Its text and stack are those of the value where it has them. */
export function functionError(reason: unknown, place: FunctionPlace): TesturioError {
	const thrown = readThrown(reason);
	const frames = thrown.stack?.split("\n").filter((line) => /^\s*at /.test(line));
	const details = { ...place, reason: thrown.text, errorName: thrown.name, sourceLocation: placeOf(thrown) };
	const error = createError("ERR_HANDLER_THREW", details, { cause: reason });
	if (frames?.length) error.stack = [`${error.name}: ${error.message}`, ...frames].join("\n");
	return error;
}

/** What is known of a thrown value. A getter of it may throw as well. */
export function readThrown(reason: unknown): { text: string; name: string; stack?: string } {
	if (!(reason instanceof Error)) {
		const text = typeof reason === "string" && reason ? reason : `${describeThrown(reason)} was thrown`;
		return { text, name: reason === null ? "null" : typeof reason };
	}
	const name = readText(reason, "name") || "Error";
	return { text: readText(reason, "message") || `${name} without a message`, name, stack: readText(reason, "stack") };
}

/** On one line, because it is the title of the message */
function describeThrown(reason: unknown): string {
	try {
		return describeValue(reason).replace(/\s*\n\s*/g, " ");
	} catch {
		return "a value that cannot be shown";
	}
}

function readText(error: Error, field: "name" | "message" | "stack"): string | undefined {
	try {
		const value: unknown = error[field];
		return typeof value === "string" ? value : undefined;
	} catch {
		return undefined;
	}
}

/** Of chai and node:assert by their name, of jest by its field */
function isAssertionError(reason: unknown): reason is Error {
	return reason instanceof Error && (readText(reason, "name") === "AssertionError" || "matcherResult" in reason);
}
