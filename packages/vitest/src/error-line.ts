/**
 * An error in one line, for the list of the tests. "Failed Tests" at the end of the run has the whole text.
 */

import { stripVTControlCharacters } from "node:util";
import { shorten } from "testurio/internal";
import type { TestError } from "vitest";
import type { ResultMessage } from "./messages";
import { oneLine } from "./one-line";

/** Characters of a value */
const VALUE_LIMIT = 60;

/** What the errors of assert() and expect() tell. A value may hold line breaks */
const RETURNED = /\n {2}The predicate returned (.*)\.$/m;
const COMPARED = /\n {2}Expected: ([\s\S]*?)\n {2}Received: ([\s\S]*?)(?=\n {2}(?:At|Caused by): |\n\n {2}Diff: |$)/;
/** Here the value alone tells what was expected */
const EQUAL = /^(?:toBe|toEqual|toStrictEqual) /;

/** "expected 1 to be 2", as Vitest writes it */
const HAS_VALUES = /\bexpected .+ to /;

/** @param result - Of the try with this error, when the test is one of testurio */
export function errorLine(error: Pick<TestError, "message" | "expected" | "actual">, result?: ResultMessage): string {
	const line = firstLine(error.message);
	if (!result) return line;
	const reason = reasonOf(error.message);
	if (reason) {
		return line.replace(/\bAssertion failed(?:: (.*))?$/, (_, own: string | undefined) => {
			const name = own ?? failedCheck(result);
			return `Assertion ${name ? `"${oneLine(name)}" ` : ""}failed: ${reason}`;
		});
	}
	const { expected, actual } = error;
	if (expected === undefined || actual === undefined || HAS_VALUES.test(line)) return line;
	return `${line.replace(/[:.]$/, "")}: ${difference(expected, actual)}`;
}

/** Without the codes of the terminal when there are more lines: the end of a colour may stand in one of them */
function firstLine(text: string): string {
	const plain = stripVTControlCharacters(String(text)).trimStart();
	return plain.includes("\n") ? plain.split(/\r?\n/, 1)[0] : text;
}

/** The text that the user has given to the check */
function failedCheck({ steps }: ResultMessage): string | undefined {
	return steps.flatMap(({ assertions = [] }) => assertions).find(({ passed }) => !passed)?.description;
}

function reasonOf(message: string): string | undefined {
	const [, returned] = RETURNED.exec(message) ?? [];
	if (returned) return `the predicate returned ${short(returned)}`;
	const [, expected, actual] = COMPARED.exec(message) ?? [];
	return expected && difference(expected.replace(EQUAL, ""), actual);
}

function difference(expected: string, actual: string): string {
	return `expected ${short(expected)}, received ${short(actual)}`;
}

function short(value: string): string {
	return shorten(oneLine(value).replaceAll(/ +/g, " "), VALUE_LIMIT);
}
