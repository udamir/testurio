/**
 * What crosses from the tests to the main process of Vitest.
 */

import { inspect } from "node:util";
import { serialize } from "node:v8";
import type { TestCaseResult, TestStepResult } from "testurio";
import { describe, expect, it } from "vitest";
import { errorFrom, errorMessage, hiddenWarnings, plainCopy, resultMessage } from "../../packages/vitest/src/messages";

class Account {
	readonly name = "ann";
	readonly password = "s3cret";
	get token() {
		return "s3cret";
	}
}

const cycle: { name: string; password: string; self?: object } = { name: "loop", password: "s3cret" };
cycle.self = cycle;

const fail = () => {
	throw new Error("no value");
};

const throwing = Object.defineProperty({ name: "getter", password: "s3cret" }, "bad", {
	enumerable: true,
	get: fail,
});

/** Fails for what Vitest cannot send to its main process */
const canBeSent = (value: unknown) => {
	structuredClone(value);
	serialize(value);
};

describe("plainCopy()", () => {
	it.each<[string, unknown, unknown]>([
		["a function", { run: () => 1, password: "s3cret" }, expect.objectContaining({ password: "***" })],
		["a symbol", { mark: Symbol("one"), password: "s3cret" }, expect.objectContaining({ password: "***" })],
		["a proxy", new Proxy({ name: "ann", password: "s3cret" }, {}), { name: "ann", password: "***" }],
		["an object of a class", new Account(), { name: "ann", password: "***" }],
		["a getter that throws", throwing, expect.objectContaining({ name: "getter", password: "***" })],
		["a BigInt", { big: 10n, password: "s3cret" }, { big: 10n, password: "***" }],
		["a date", { at: new Date(0), password: "s3cret" }, { at: new Date(0), password: "***" }],
		["a secret in a text", { text: "token=s3cret" }, { text: "token=***" }],
		["a Set", new Set([{ password: "s3cret" }]), new Set([{ password: "***" }])],
		["a Map", new Map([["authorization", "Bearer s3cret"]]), new Map([["authorization", "***"]])],
		["an Error", new TypeError("password=s3cret"), expect.objectContaining({ message: "password=***" })],
		["toJSON()", { price: { cents: 1, toJSON: () => "10.5 EUR token=s3cret" } }, { price: "10.5 EUR token=***" }],
		["toJSON() that throws", { toJSON: () => fail() }, "[toJSON() threw Error: no value]"],
		["shared memory", { bytes: new SharedArrayBuffer(8) }, { bytes: {} }],
		["nothing", undefined, undefined],
	])("T-47: %s", (_, value, expected) => {
		const copy = plainCopy(value);
		canBeSent(copy);
		expect(copy).toEqual(expected);
		expect(inspect(copy, { depth: 9 })).not.toContain("s3cret");
	});

	it("T-47: a cycle ends", () => {
		const copy = plainCopy(cycle);
		canBeSent(copy);
		expect(copy).toMatchObject({ name: "loop", password: "***" });
	});

	it("T-47: bytes stay bytes", () => {
		const copy = plainCopy({ body: Buffer.from([1, 2, 255]) });
		canBeSent(copy);
		expect(copy.body).toBeInstanceOf(Uint8Array);
		expect([...copy.body]).toEqual([1, 2, 255]);
	});

	it("T-47: a long text stays whole", () => {
		const text = "x".repeat(5 * 1024 * 1024);
		expect(plainCopy({ text }).text).toHaveLength(text.length);
		// Also when the object cannot be cloned
		expect(plainCopy({ text, run: () => 1 }).text).toHaveLength(text.length);
	});

	it("T-47: changes nothing in the object of the test", () => {
		const value = { password: "s3cret", list: [new Account()] };
		plainCopy(value);
		expect(value.password).toBe("s3cret");
		expect(value.list[0]).toBeInstanceOf(Account);
	});
});

describe("resultMessage()", () => {
	const step: TestStepResult = {
		stepNumber: 1,
		type: "onResponse",
		description: "Handle response",
		status: "failed",
		passed: false,
		duration: 1,
		startTime: 1,
		endTime: 2,
		metadata: { response: { body: Buffer.from([255]), run: () => 1 }, request: { password: "s3cret" } },
		assertions: [
			{ passed: true, expected: "a", actual: "a" },
			{ passed: false, expected: { password: "one" }, actual: { password: "two" } },
		],
	};
	const result: TestCaseResult = {
		testCaseId: "1",
		name: "Get user",
		status: "failed",
		passed: false,
		duration: 1,
		startTime: 1,
		endTime: 2,
		steps: [step],
		passedSteps: 0,
		failedSteps: 1,
		skippedSteps: 0,
		totalSteps: 1,
		error: "wrong",
		warnings: [],
		failure: {
			status: "failed",
			label: "ExpectAssertionError",
			error: new Error("wrong"),
			expected: { password: "one" },
			actual: { password: "two" },
		},
	};

	it("T-47: has no error object, and shows that a hidden value differs", () => {
		const message = resultMessage(result, false);
		canBeSent(message);
		expect(message.failure).toEqual({
			status: "failed",
			label: "ExpectAssertionError",
			expected: { password: "***" },
			actual: { password: "*** (other value)" },
		});
	});

	it("T-49: payloads only when they are needed, and always what a failed check compared", () => {
		const [short] = resultMessage(result, false).steps;
		expect(short.metadata).toBeUndefined();
		expect(short.assertions).toEqual([
			{ passed: true },
			{ passed: false, expected: { password: "***" }, actual: { password: "*** (other value)" } },
		]);

		const [long] = resultMessage(result, true).steps;
		canBeSent(long);
		expect(long.metadata?.request).toEqual({ password: "***" });
		expect(long.assertions?.[0]).toEqual({ passed: true, expected: "a", actual: "a" });
	});
});

describe("errors and warnings", () => {
	it("an error keeps its name and stack", () => {
		const error = new TypeError("no such field, token=s3cret");
		const back = errorFrom(structuredClone(errorMessage(error)));
		expect(back).toBeInstanceOf(Error);
		expect(back).toMatchObject({ name: "TypeError", message: "no such field, token=***" });
		expect(back.stack).toContain("vitest-messages.test.ts");
	});

	it("a warning that the error shows already is left out", () => {
		const warnings = [
			{ code: "WARN_NO_STEPS", message: "one", details: {} },
			{ code: "WARN_NO_STEPS", message: "two token=s3cret", details: {} },
		] satisfies TestCaseResult["warnings"];
		expect(hiddenWarnings(warnings, undefined)).toEqual(["one", "two token=***"]);
		expect(hiddenWarnings(warnings, "failed: one")).toEqual(["two token=***"]);
	});
});
