/**
 * Options of the reporter for Vitest. What it prints is in tests/integration/vitest-output.
 */

import TesturioReporter, { TesturioReporter as Named } from "@testurio/vitest/reporter";
import { SilentReporter, UsageError } from "testurio";
import { describe, expect, it } from "vitest";

/** As a config of JavaScript gives it */
const create = (options: unknown) => Reflect.construct(TesturioReporter, [options]);

describe("TesturioReporter", () => {
	it("is the default export too, and needs no options", () => {
		expect(TesturioReporter).toBe(Named);
		expect(() => new TesturioReporter()).not.toThrow();
		expect(() => new TesturioReporter({ verbose: true, reporters: [new SilentReporter()] })).not.toThrow();
		for (const view of ["auto", "live", "plain"] as const) expect(() => new TesturioReporter({ view })).not.toThrow();
	});

	it.each([
		[{ verbos: true }, /"verbos" for TesturioReporter: expected one of verbose, reporters, view/],
		[{ verbose: "yes" }, /"verbose".* true or false/s],
		[{ reporters: new SilentReporter() }, /"reporters".* a list of reporters of testurio/s],
		[{ reporters: [SilentReporter] }, /create the reporter with new/],
		[{ reporters: ["junit"] }, /a reporter object with a name/],
		[{ view: "on" }, /"view".* "auto", "live" or "plain", received "on"/s],
		[{ view: true }, /"view".* "auto", "live" or "plain"/s],
		["verbose", /an object/],
	])("names a wrong option: %j", (options, text) => {
		expect(() => create(options)).toThrow(UsageError);
		expect(() => create(options)).toThrow(text);
	});
});
