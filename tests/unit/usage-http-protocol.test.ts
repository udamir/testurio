/**
 * Wrong options of the HTTP protocol.
 */

import { HttpProtocol, type HttpProtocolOptions } from "testurio";
import { describe, expect, it } from "vitest";

/** Options as a test in JavaScript may give them */
function create(options: object): HttpProtocol {
	return new HttpProtocol(options as HttpProtocolOptions);
}

describe("options of HttpProtocol", () => {
	it.each([
		["maxConnections", 0, "a whole number above 0"],
		["maxConnections", -1, "a whole number above 0"],
		["maxConnections", 1.5, "a whole number above 0"],
		["maxConnections", "4", "a whole number above 0"],
		["timeout", Number.NaN, "milliseconds"],
		["timeout", -1, "milliseconds"],
		["protoPath", "a.yaml", "one of schema, timeout, maxConnections"],
	])("T-USE-34: refuses %s: %s", (path, value, expected) => {
		const details = { owner: "HttpProtocol", path, expected: expect.stringContaining(expected) };
		expect(() => create({ [path]: value })).toThrow(
			expect.objectContaining({ code: "ERR_INVALID_OPTION", details: expect.objectContaining(details) })
		);
	});

	it("refuses a path of a file as schema", () => {
		expect(() => create({ schema: "openapi.yaml" })).toThrow(expect.objectContaining({ code: "ERR_INVALID_SCHEMA" }));
	});

	it("T-USE-34: accepts none, and all with good values", () => {
		expect(() => new HttpProtocol()).not.toThrow();
		expect(() => new HttpProtocol({ timeout: 0, maxConnections: 1, schema: {} })).not.toThrow();
	});
});
