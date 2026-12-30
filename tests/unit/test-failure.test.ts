/**
 * Which errors are a failed check, also when they come from another copy of testurio.
 */

import * as testurio from "testurio";
import * as internal from "testurio/internal";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { act, runCase } from "../helpers/run-case";

/** The same sources once more, as CommonJS beside ESM has them: classes of its own */
let copy: typeof testurio;
let copyInternal: typeof internal;

beforeAll(async () => {
	vi.resetModules();
	copy = await import("testurio");
	copyInternal = await import("testurio/internal");
});

type ErrorClass = abstract new (...args: never[]) => Error;

interface Kind {
	name: string;
	/** The class of a copy */
	classOf: (source: typeof testurio, hidden: typeof internal) => ErrorClass;
	make: (source: typeof testurio, hidden: typeof internal) => Error;
}

const PLACE = { componentName: "api", operationId: "buy", direction: "request" };

const KINDS: Kind[] = [
	{ name: "TesturioError", classOf: (s) => s.TesturioError, make: (s) => new s.TesturioError("no") },
	{ name: "UsageError", classOf: (s) => s.UsageError, make: (s) => new s.UsageError("no") },
	{ name: "TransportError", classOf: (s) => s.TransportError, make: (s) => new s.TransportError("no") },
	{
		name: "AssertionFailedError",
		classOf: (s) => s.AssertionFailedError,
		make: (s) => new s.AssertionFailedError("no"),
	},
	{
		name: "ExpectAssertionError",
		classOf: (s) => s.ExpectAssertionError,
		make: (s) => new s.ExpectAssertionError({ operator: "toBe", expected: 1, actual: 2 }),
	},
	{ name: "ValidationError", classOf: (s) => s.ValidationError, make: (s) => new s.ValidationError("no", PLACE) },
	{ name: "CodecError", classOf: (s) => s.CodecError, make: (s) => new s.CodecError("no", "json", "decode") },
	{ name: "TimeoutError", classOf: (s) => s.TimeoutError, make: (s) => new s.TimeoutError("no") },
	{
		name: "RetryTimeoutError",
		classOf: (s) => s.RetryTimeoutError,
		make: (s) => new s.RetryTimeoutError(1, 2, undefined, undefined, "it"),
	},
	{ name: "DropMessageError", classOf: (_, h) => h.DropMessageError, make: (_, h) => new h.DropMessageError() },
];

describe("instanceof", () => {
	it.each(KINDS)("T-16: $name knows the errors of another copy, in both directions", ({ classOf, make }) => {
		const [own, other] = [classOf(testurio, internal), classOf(copy, copyInternal)];
		expect(other).not.toBe(own);

		expect(make(copy, copyInternal)).toBeInstanceOf(own);
		expect(make(testurio, internal)).toBeInstanceOf(other);
		expect(make(copy, copyInternal)).toBeInstanceOf(testurio.TesturioError);
	});

	it("T-16: a class is not taken for another one", () => {
		expect(new copy.ExpectAssertionError({ operator: "toBe", expected: 1, actual: 2 })).toBeInstanceOf(
			testurio.AssertionFailedError
		);
		expect(new copy.RetryTimeoutError(1, 2, undefined, undefined, "it")).toBeInstanceOf(testurio.TimeoutError);
		expect(new copy.UsageError("no")).not.toBeInstanceOf(testurio.AssertionFailedError);
		expect(new copy.AssertionFailedError("no")).not.toBeInstanceOf(testurio.ExpectAssertionError);
		for (const value of [new Error("no"), { name: "UsageError" }, "no", null, undefined]) {
			expect(value instanceof testurio.TesturioError).toBe(false);
		}
	});

	it("T-16: reads nothing from the value, whose fields may throw", () => {
		const hostile = new Proxy(new Error("no"), {
			get() {
				throw new Error("not to be read");
			},
		});

		expect(hostile instanceof testurio.TesturioError).toBe(false);
		expect(Object.create(null) instanceof testurio.TesturioError).toBe(false);
	});

	it("T-16: a class of a user works as before, also with another copy", () => {
		class Mine extends testurio.AssertionFailedError {}

		expect(new Mine("no")).toBeInstanceOf(Mine);
		expect(new Mine("no")).toBeInstanceOf(testurio.AssertionFailedError);
		expect(new Mine("no")).toBeInstanceOf(copy.AssertionFailedError);
		expect(new testurio.AssertionFailedError("no")).not.toBeInstanceOf(Mine);
		expect(new copy.AssertionFailedError("no")).not.toBeInstanceOf(Mine);
	});
});

/** The result of a test case whose step throws this */
const thrown = (value: unknown) =>
	runCase([], (test) =>
		act(test, () => {
			throw value;
		})
	);

/** As Jest and Playwright throw */
const checkOfOthers = (matcherResult: unknown) => Object.assign(new Error("Received 1"), { matcherResult });

describe("failed or broken", () => {
	it("T-16: a failed check of another copy is failed, and keeps its code", async () => {
		const assertion = await thrown(new copy.AssertionFailedError("no", { code: "box/NO" }));
		const validation = await thrown(new copy.ValidationError("no", PLACE));
		const usage = await thrown(new copy.UsageError("no", { code: "ERR_INVALID_ARGUMENT" }));

		expect([assertion.status, assertion.failure?.code]).toEqual(["failed", "box/NO"]);
		expect([validation.status, validation.failure?.code]).toEqual(["failed", "ERR_VALIDATION"]);
		expect([usage.status, usage.failure?.code]).toEqual(["broken", "ERR_INVALID_ARGUMENT"]);
	});

	it("T-16: an error with an object matcherResult is failed", async () => {
		const error = checkOfOthers({ pass: false });

		const result = await thrown(error);

		expect(result.status).toBe("failed");
		expect(result.failure?.error).toBe(error);
	});

	it.each([
		["matcherResult is a text", checkOfOthers("no")],
		["matcherResult is true", checkOfOthers(true)],
		["matcherResult is null", checkOfOthers(null)],
		["matcherResult is undefined", checkOfOthers(undefined)],
		["no error has the matcherResult", { matcherResult: { pass: false } }],
	])("T-16: broken when %s", async (_, value) => {
		expect((await thrown(value)).status).toBe("broken");
	});

	it("T-16: a matcherResult that throws when it is read leaves the error broken", async () => {
		const error = Object.defineProperty(new Error("odd"), "matcherResult", {
			get() {
				throw new Error("not to be read");
			},
		});

		const result = await thrown(error);

		expect(result.status).toBe("broken");
		expect(result.failure?.error).toBe(error);
		expect(result.error).toMatch(/^odd/);
	});
});
