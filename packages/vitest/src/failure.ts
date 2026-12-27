/**
 * Turns the result of a test case into the error that Vitest shows.
 */

import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { TestCaseResult } from "testurio";
import { captureSourceFrame, pathBelow, redactPair } from "testurio/internal";

/** @param place - Line of a stack that is used when the result has no line in the test */
export function failureOf(
	{ error: text, failure, stackTrace }: Pick<TestCaseResult, "error" | "failure" | "stackTrace">,
	place?: string
): Error {
	const from = failure?.sourceLocation;
	const error = new Error(ownText(text ?? "", { from, hasDiff: failure?.expected !== undefined }));
	error.name = failure?.label ?? "Error";
	const frames = userFrames(`${from ? `    at ${path.resolve(from)}` : ""}\n${stackTrace}`);
	setFrames(error, frames.length > 0 ? frames : [place]);
	if (failure?.expected !== undefined) Object.assign(error, redactPair(failure.expected, failure.actual));
	return error;
}

/** From the empty line before it to the next line of the message. Values stand further to the right, or after a sign. */
const DIFF = /\n\n {2}Diff: \n[\s\S]*?(?=\n {2}(?:At|Caused by): |$)/;

/** The text of a failed expect() without what Vitest adds: the line of a stack, and the difference with its colours */
function ownText(text: string, { from, hasDiff }: { from?: string; hasDiff: boolean }): string {
	const withoutLine = from ? text.replace(`\n  at ${from}`, "") : text;
	// Files of JSON and JUnit hold the text as it is
	return stripVTControlCharacters(hasDiff ? withoutLine.replace(DIFF, "") : withoutLine);
}

const isForeign = (file: string) =>
	pathBelow(import.meta.dirname, file) !== undefined || /[\\/]node_modules[\\/]/.test(file);

/** Lines of a stack in the code of the user, each once. Frames of testurio, Node and other packages tell nothing. */
function userFrames(stack: string): string[] {
	const places = new Map<string, string>();
	for (const line of stack.split("\n").filter(Boolean)) {
		const frame = captureSourceFrame(undefined, line);
		// A relative path belongs to the text of the error. The rules of Windows know the paths of every system.
		if (!frame || !path.win32.isAbsolute(frame.file) || isForeign(frame.file)) continue;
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
