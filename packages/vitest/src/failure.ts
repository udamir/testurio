/**
 * Turns the result of a test case into the error that Vitest shows.
 */

import path from "node:path";
import type { TestCaseResult } from "testurio";
import { captureSourceFrame, redactPair } from "testurio/internal";

/** @param place - Line of a stack that is used when the result has no line in the test */
export function failureOf({ error: text, failure, stackTrace }: TestCaseResult, place?: string): Error {
	const from = failure?.sourceLocation;
	// The text of a failed expect() has a line of a stack, which Vitest would show twice
	const error = new Error(from ? text?.replace(`\n  at ${from}`, "") : text);
	error.name = failure?.label ?? "Error";
	const frames = userFrames(`${from ? `    at ${path.resolve(from)}` : ""}\n${stackTrace}`);
	setFrames(error, frames.length > 0 ? frames : [place]);
	if (failure?.expected !== undefined) Object.assign(error, redactPair(failure.expected, failure.actual));
	return error;
}

const isForeign = (file: string) =>
	file.startsWith(import.meta.dirname + path.sep) || /[\\/]node_modules[\\/]/.test(file);

/** Lines of a stack in the code of the user, each once. Frames of testurio, Node and other packages tell nothing. */
function userFrames(stack: string): string[] {
	const places = new Map<string, string>();
	for (const line of stack.split("\n").filter(Boolean)) {
		const frame = captureSourceFrame(undefined, line);
		// A relative path belongs to the text of the error
		if (!frame || !path.isAbsolute(frame.file) || isForeign(frame.file)) continue;
		const place = `${frame.file}:${frame.line}:${frame.column}`;
		if (!places.has(place)) places.set(place, line);
	}
	return [...places.values()];
}

export function setFrames(error: Error, frames: ReadonlyArray<string | undefined>): void {
	error.stack = [`${error.name}: ${error.message}`, ...frames.filter(Boolean)].join("\n");
}

/** The same error with a text before its own */
export function prefixed(error: Error, prefix: string): Error {
	const { message, stack } = error;
	error.message = prefix + message;
	error.stack = stack?.replace(message, () => error.message);
	return error;
}
