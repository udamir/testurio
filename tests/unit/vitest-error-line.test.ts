/**
 * An error in one line, for the list of the tests.
 */

import assert from "node:assert/strict";
import { type AssertionResult, expect as check, type TestCaseResult } from "testurio";
import { addPlace, createError } from "testurio/internal";
import { describe, expect, it } from "vitest";
import { errorLine } from "../../packages/vitest/src/error-line";
import { failureOf } from "../../packages/vitest/src/failure";
import { resultMessage } from "../../packages/vitest/src/messages";

const times = { startTime: 0, endTime: 0, duration: 0 };
const step = { type: "waitResponse" as const, description: "", status: "skipped" as const, passed: false, ...times };

function resultOf(assertions: AssertionResult[] = [], more: Partial<TestCaseResult> = {}): TestCaseResult {
	const first = { ...step, stepNumber: 1, passed: true, assertions: [{ passed: true, description: "first" }] };
	return {
		testCaseId: "1",
		name: "Get user",
		passed: false,
		status: "failed",
		...times,
		steps: [first, { ...step, stepNumber: 2, assertions }, { ...step, stepNumber: 3 }],
		warnings: [],
		totalSteps: 3,
		passedSteps: 1,
		failedSteps: 1,
		skippedSteps: 1,
		...more,
	};
}

/** The line of an error that `assert(description, …)` throws in the second step */
function lineOf(run: () => unknown, description?: string): string {
	const error = addPlace(errorOf(run), { testCase: "Get user", step: 2, steps: 3 });
	const { expected, actual } = { expected: undefined, actual: undefined, ...error };
	const result = resultOf(
		[
			{ passed: true, description: "is there" },
			{ passed: false, description },
		],
		{
			error: error.message,
			failure: { status: "failed", label: error.name, error, expected, actual },
		}
	);
	// As Vitest sends it
	const sent = { expected: undefined, actual: undefined, ...failureOf(result) };
	const [wanted, received] = [sent.expected, sent.actual].map((value) => JSON.stringify(value, undefined, 2));
	return errorLine(
		{ message: failureOf(result).message, expected: wanted, actual: received },
		resultMessage(result, false)
	);
}

function errorOf(run: () => unknown): Error {
	try {
		run();
	} catch (error) {
		if (error instanceof Error) return error;
	}
	throw new Error("It has not failed.");
}

const returned = (value: string, description?: string) => () => {
	throw createError("ERR_ASSERTION", { returned: value, description, actual: '{"code":401}' });
};

describe("T-136: the line of an error", () => {
	it.each<[string, () => unknown, string | undefined, string]>([
		[
			"expect() with the text of the check",
			() => check(401).toBe(200),
			"is ok",
			'Assertion "is ok" failed: expected 200, received 401',
		],
		["without a text", () => check("one").toBe("two"), undefined, 'Assertion failed: expected "two", received "one"'],
		[
			"a list",
			() => check([1, { a: 1 }]).toEqual([1]),
			"rows",
			'Assertion "rows" failed: expected [ 1 ], received [ 1, { "a": 1 } ]',
		],
		[
			"another check than equal",
			() => check(3).toBeGreaterThan(5),
			"many",
			'Assertion "many" failed: expected toBeGreaterThan 5, received 3',
		],
		["not", () => check(5).not.toBe(5), undefined, "Assertion failed: expected not.toBe 5, received 5"],
		["without a value", () => check(0).toBeTruthy(), "on", 'Assertion "on" failed: expected toBeTruthy, received 0'],
		[
			"a value with line breaks",
			() => check("a\n  Received: b\n\nc").toBe("a\nb"),
			undefined,
			'Assertion failed: expected "a b", received "a Received: b c"',
		],
		[
			"a predicate",
			returned("false", "is done"),
			"is done",
			'Assertion "is done" failed: the predicate returned false',
		],
		["a predicate without a text", returned('""'), undefined, 'Assertion failed: the predicate returned ""'],
		[
			"a check of a value of another type",
			() => {
				// @ts-expect-error -- as it is without types
				check("a").toBeGreaterThan(5);
			},
			"many",
			"Assertion failed: toBeGreaterThan needs a number, received string",
		],
		[
			"assert of Node",
			() => assert.equal(1, 2),
			undefined,
			"Expected values to be strictly equal: expected 2, received 1",
		],
		[
			"assert of Node with a text",
			() => assert.deepEqual({ a: 1 }, { a: 2 }, "same user."),
			undefined,
			'same user: expected { "a": 2 }, received { "a": 1 }',
		],
		["expect() of Vitest", () => expect(1).toBe(2), undefined, "expected 1 to be 2 // Object.is equality"],
		[
			"any other error",
			() => {
				throw new Error("no connection\nExpected: one");
			},
			"is ok",
			"no connection",
		],
	])("%s", (_, run, description, line) => {
		expect(lineOf(run, description)).toBe(line);
	});

	it("long values, secrets and codes of the terminal", () => {
		expect(lineOf(() => check("x".repeat(500)).toBe("y".repeat(500)))).toBe(
			`Assertion failed: expected "${"y".repeat(56)}..., received "${"x".repeat(56)}...`
		);
		const secret = lineOf(() => check("password=one").toBe("password=two"), "token=abc \u001b[2J‮is ok");
		expect(secret).toMatch(
			/^Assertion "token=\*\*\* is ok" failed: expected "password=\*\*\*.*received "password=\*\*\*/
		);
	});

	it("an earlier test case of a flow", () => {
		const { message } = errorOf(returned("false", "is done"));
		const text = `"Order", which runs before "Pay" in "Checkout", failed: ${message}`;
		expect(errorLine({ message: text }, resultOf())).toBe(
			'"Order", which runs before "Pay" in "Checkout", failed: Assertion "is done" failed: the predicate returned false'
		);
	});

	it("a test that is not one of testurio keeps its first line", () => {
		const { message } = errorOf(returned("false", "is done"));
		expect(errorLine({ message, expected: "1", actual: "2" })).toBe("Assertion failed: is done");
		expect(errorLine({ message: "\u001b[1mone\u001b[22m" })).toBe("\u001b[1mone\u001b[22m");
		expect(errorLine({ message: "\n\n \u001b[1mone\r\ntwo\u001b[22m" })).toBe("one");
		expect(errorLine({ message: "" })).toBe("");
	});
});
