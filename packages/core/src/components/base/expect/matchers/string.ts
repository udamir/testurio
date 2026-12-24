/**
 * String matchers
 */

import { ExpectAssertionError } from "../expect-assertion-error";
import { captureSourceFrame } from "../source-frame";
import { wrongType } from "./wrong-type";

function assertString(actual: unknown, op: string): string {
	if (typeof actual !== "string") {
		throw wrongType(op, "a string", actual);
	}
	return actual;
}

/** test() of a pattern with the flag g or y goes on from `lastIndex`, a copy starts at 0 */
function testPattern(pattern: RegExp, text: string): boolean {
	return new RegExp(pattern).test(text);
}

export function toMatch(actual: unknown, expected: string | RegExp, negated: boolean): void {
	const s = assertString(actual, "toMatch");
	const passed = typeof expected === "string" ? s.includes(expected) : testPattern(expected, s);
	if (passed !== negated) return;
	throw new ExpectAssertionError({
		operator: negated ? "not.toMatch" : "toMatch",
		expected,
		expectedText: typeof expected === "string" ? undefined : String(expected),
		actual: s,
		sourceLocation: captureSourceFrame(toMatch),
	});
}

export function toContainString(actual: unknown, expected: string, negated: boolean): void {
	const s = assertString(actual, "toContain");
	const passed = s.includes(expected);
	if (passed !== negated) return;
	throw new ExpectAssertionError({
		operator: negated ? "not.toContain" : "toContain",
		expected,
		actual: s,
		sourceLocation: captureSourceFrame(toContainString),
	});
}
