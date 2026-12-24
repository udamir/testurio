/**
 * Checks of options.
 */

import { readFileSync } from "node:fs";
import { TesturioError } from "testurio";
import {
	checkAddress,
	checkDuration,
	checkFunction,
	checkOptions,
	checkPort,
	checkSchemaMap,
	checkTls,
	required,
	type SchemaKind,
} from "testurio/internal";
import { describe, expect, it } from "vitest";
import { z } from "zod";

const owner = 'Client "api"';

function failure(run: () => unknown): TesturioError {
	try {
		run();
	} catch (error) {
		if (error instanceof TesturioError) return error;
		throw error;
	}
	throw new Error("Expected a TesturioError");
}

describe("checkOptions", () => {
	const rules = { timeout: checkDuration, listenAddress: required(checkAddress), onError: checkFunction };

	it("accepts the known options", () => {
		const options = { timeout: 5, listenAddress: { host: "::1", port: 0 }, onError: undefined };
		expect(() => checkOptions(owner, options, rules)).not.toThrow();
	});

	it.each<[string, unknown, string, string]>([
		["no object", undefined, "options", "an object"],
		["an unknown option", { listenAddress: { host: "h", port: 1 }, timeot: 1 }, "timeot", "one of timeout, "],
		["a missing option", {}, "listenAddress", "an address"],
		["a text as function", { listenAddress: { host: "h", port: 1 }, onError: "x" }, "onError", "a function"],
	])("refuses %s", (_, options, path, expected) => {
		const error = failure(() => checkOptions(owner, options, rules));
		expect(error).toMatchObject({ name: "UsageError", code: "ERR_INVALID_OPTION", details: { owner, path } });
		expect(error.details.expected).toContain(expected);
	});

	it.each([Number.NaN, -1, 2 ** 31, Number.POSITIVE_INFINITY, "5", null])("refuses %s as duration", (value) => {
		expect(failure(() => checkDuration(owner, "timeout", value)).code).toBe("ERR_INVALID_OPTION");
	});

	it.each([-1, 65536, 1.5, "80", Number.NaN])("refuses %s as port", (value) => {
		expect(failure(() => checkPort(owner, "port", value)).code).toBe("ERR_INVALID_OPTION");
	});

	it.each([
		["http://localhost", "host"],
		["localhost:80", "host"],
		["", "host"],
		[5, "host"],
	])("refuses %s as host", (host, field) => {
		const error = failure(() => checkAddress(owner, "targetAddress", { host, port: 80 }));
		expect(error.details.path).toBe(`targetAddress.${field}`);
	});
});

describe("checkSchemaMap", () => {
	it.each<[string, unknown, SchemaKind, string]>([
		["a path of a .proto file", "service.proto", "sync", "schema"],
		["a number", 5, "sync", "schema"],
		["a text as schema", { g: { request: "x" } }, "sync", "schema.g.request"],
		["one schema instead of a map", z.object({ id: z.number() }), "sync", "schema"],
		["one schema instead of topics", z.object({ id: z.number() }), "topics", "schema"],
		["a schema without direction", { g: z.string() }, "sync", "schema.g"],
		["a text as message schema", { clientMessages: { ping: "x" } }, "async", "schema.clientMessages.ping"],
		["a text as topic schema", { orders: "x" }, "topics", "schema.orders"],
	])("T-USE-32: refuses %s", (_, schema, kind, path) => {
		const error = failure(() => checkSchemaMap(owner, "schema", schema, kind));
		expect(error).toMatchObject({ name: "UsageError", code: "ERR_INVALID_SCHEMA", details: { owner, path } });
		expect(error.message).toContain("protoPath");
	});

	it.each<[unknown, SchemaKind]>([
		[{}, "sync"],
		[undefined, "sync"],
		[{ g: { request: z.string() }, h: {} }, "sync"],
		[{ clientMessages: { ping: z.string() } }, "async"],
		[{ orders: { parse: (data: unknown) => data } }, "topics"],
	])("T-USE-32: accepts %j", (schema, kind) => {
		expect(() => checkSchemaMap(owner, "schema", schema, kind)).not.toThrow();
	});
});

describe("checkTls", () => {
	const pem = (name: string) => readFileSync(new URL(`../fixtures/tls/${name}.pem`, import.meta.url), "utf8");
	const [cert, key, expired, otherKey] = ["cert", "key", "expired-cert", "other-key"].map(pem);
	const place = { component: "api", componentType: "Server" };

	it.each<[string, object, string, string]>([
		["a word", { cert: "nonsense", key }, "cert", "is no PEM text"],
		["a path", { cert: "./server.crt", key }, "cert", "looks like a path"],
		["an empty text", { cert: "", key }, "cert", "is empty"],
		["a Buffer", { cert: Buffer.from(cert), key }, "cert", "must be PEM text"],
		["a broken certificate", { cert: cert.replace("MII", "XXX"), key }, "cert", "cannot be read"],
		["the key of another certificate", { cert, key: otherKey }, "key", "does not belong to tls.cert"],
		["a certificate without key", { cert }, "key", "is missing"],
		["no certificate on a server", { enabled: true }, "cert", "is missing"],
		["an expired authority", { cert, key, ca: expired }, "ca", "expired on 2020-01-02"],
		["a word as authority", { cert, key, ca: "nonsense" }, "ca", "is no PEM text"],
	])("T-USE-33: refuses %s", (_, tls, field, reason) => {
		const error = failure(() => checkTls(tls, { ...place, server: true }));
		expect(error).toMatchObject({ name: "UsageError", code: "ERR_INVALID_TLS", details: { ...place, field } });
		expect(error.message).toContain(`Server "api": option "tls.${field}" ${reason}`);
		for (const secret of ["nonsense", "server.crt,", cert.slice(100, 140), key.slice(100, 140)]) {
			expect(error.message + JSON.stringify(error.details)).not.toContain(secret);
		}
	});

	it("T-USE-33: an authority alone switches TLS on", () => {
		expect(checkTls({ ca: cert })).toEqual({ enabled: true, ca: cert });
	});

	it("T-USE-33: accepts a bundle with one valid authority", () => {
		expect(() => checkTls({ ca: `${expired}\n${cert}` })).not.toThrow();
	});

	it("T-USE-33: enabled: false ignores the rest", () => {
		expect(checkTls({ enabled: false, cert: "nonsense" }, { server: true })).toBeUndefined();
		expect(checkTls(undefined, { server: true })).toBeUndefined();
	});

	it("T-USE-33: refuses unknown options", () => {
		expect(failure(() => checkTls({ rejectUnauthorized: false }))).toMatchObject({
			code: "ERR_INVALID_TLS",
			details: { field: "rejectUnauthorized" },
		});
	});
});
