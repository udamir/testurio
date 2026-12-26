/**
 * The error classes, their texts and what they hide.
 */

import { inspect } from "node:util";
import * as testurio from "testurio";
import { TesturioError } from "testurio";
import {
	addPlace,
	type CatalogueCode,
	createError,
	createWarning,
	describeValue,
	ERRORS,
	redactText,
	redactValue,
	WARNINGS,
	type WarningCode,
} from "testurio/internal";
import { describe, expect, it } from "vitest";

const { UsageError, TransportError, AssertionFailedError, ExpectAssertionError, ValidationError } = testurio;
const { CodecError, TimeoutError, RetryTimeoutError } = testurio;
const classes = {
	TesturioError,
	UsageError,
	TransportError,
	AssertionFailedError,
	ExpectAssertionError,
	ValidationError,
	CodecError,
	TimeoutError,
	RetryTimeoutError,
};
const codes = Object.keys(ERRORS) as CatalogueCode[];
const warnings = Object.keys(WARNINGS) as WarningCode[];

/** A value for every field that the text of a code shows */
function sample(text: readonly string[]): Record<string, unknown> {
	const names = text.join("\n").match(/\{(\w+)\}/g) ?? [];
	return Object.fromEntries(names.map((name) => [name.slice(1, -1), `<${name.slice(1, -1)}>`]));
}

describe("catalogue", () => {
	it.each(codes)("T-HOK-35: %s", (code) => {
		const { type, text } = ERRORS[code];
		const cause = new Error("original");
		const error = createError(code, sample(text), { cause });

		expect(error).toBeInstanceOf(Error);
		expect(error).toBeInstanceOf(TesturioError);
		expect(error).toBeInstanceOf(classes[type]);
		expect(error).toMatchObject({ name: type, code, details: sample(text) });
		expect(error.cause).toBe(cause);
		expect(error.message).not.toMatch(/\{\w+\}/);
		expect(error.message.length).toBeLessThan(4000);
	});

	it("T-HOK-35: details hold plain values only", () => {
		const component = new testurio.Client("api", {
			protocol: new testurio.HttpProtocol(),
			targetAddress: { host: "localhost", port: 1 },
		});
		const cyclic: Record<string, unknown> = { password: "s3cret-cycle", run: () => 1, big: 1n };
		cyclic.self = cyclic;
		const { details } = createError("ERR_INVALID_ANSWER", {
			component: "api",
			componentType: "Client",
			method: "mockResponse",
			operation: "getUser",
			received: cyclic,
			expected: component,
			count: 3,
			known: ["a", "b"],
		});

		expect(JSON.parse(JSON.stringify(details))).toEqual(details);
		expect(details).toMatchObject({ count: 3, known: ["a", "b"] });
		expect(typeof details.expected).toBe("string");
		expect(JSON.stringify(details)).not.toContain("s3cret");
	});

	it("T-HOK-35: the existing classes keep their constructors and fields", () => {
		expect(new testurio.TimeoutError("late")).toMatchObject({ name: "TimeoutError", message: "late" });
		expect(
			new testurio.ValidationError("bad", { componentName: "api", operationId: "get", direction: "request", cause: 1 })
		).toMatchObject({
			name: "ValidationError",
			message: "bad",
			componentName: "api",
			operationId: "get",
			direction: "request",
			cause: 1,
			code: "ERR_VALIDATION",
		});
		const cause = new Error("no JSON");
		expect(testurio.CodecError.decodeError("json", cause, "{")).toMatchObject({
			name: "CodecError",
			codecName: "json",
			operation: "decode",
			data: "{",
			cause,
			code: "ERR_DECODE",
			message: expect.stringMatching(/^Failed to decode a message with json codec: no JSON/),
		});
	});

	it.each(warnings)("T-HOK-35: %s", (code) => {
		const { text } = WARNINGS[code];
		const warning = createWarning(code, sample(text));
		expect(warning).toMatchObject({ code, details: sample(text) });
		expect(warning.message).not.toMatch(/\{\w+\}/);
	});

	it("leaves no gap for an empty field and no line without a value", () => {
		const error = createError("ERR_WAIT_TIMEOUT", {
			timeout: 5,
			component: "api",
			awaited: 'event "x"',
			arrived: "nothing",
		});
		expect(error.message).toBe('Timeout after 5ms: "api" waited for event "x".\n  Arrived instead: nothing');
		expect(createError("ERR_ALREADY_CONNECTED", { component: "ws" }).message).toMatch(
			/^AsyncClient "ws" is already connected\.\n/
		);
		expect(createError("ERR_CONNECT", { componentType: "Client", component: "api", reason: "refused" }).message).toBe(
			'Client "api" could not connect: refused.'
		);
	});

	it("shows long values and lists shortened", () => {
		const { message } = createError("ERR_UNKNOWN_OPERATION", {
			operation: "x",
			known: ["a", "b", "c", "d", "e", "f", "g"],
			reason: "y".repeat(100_000),
		});
		expect(message).toContain("Known operations: a, b, c, d, e and 2 more");
		expect(message.length).toBeLessThan(4000);
	});

	it("takes component and type from the outer layer when they are missing", () => {
		const error = createError("ERR_CONNECT", { address: "localhost:1", reason: "refused" });
		expect(error.withPlace({ component: "api", componentType: "Client" })).toBe(error);
		error.withPlace({ component: "other", componentType: "Server" });

		expect(error.message).toBe('Client "api" could not connect to localhost:1: refused.');
		expect(error.details).toMatchObject({ component: "api", componentType: "Client" });
		expect(error.stack).toContain(error.message);
	});
});

describe("secrets", () => {
	it.each([
		["postgres://user:s3cret%40ss@h/db", "postgres://user:***@h/db"],
		["mongodb+srv://user:s3cret-mongo@h", "mongodb+srv://user:***@h"],
		["failed: amqp://user:s3cret-amqp@h:5672, retry", "failed: amqp://user:***@h:5672, retry"],
		["redis://:s3cret-redis@h", "redis://:***@h"],
		["wss://h/feed?token=s3cret-query&room=1", "wss://h/feed?token=***&room=1"],
		["Authorization: Bearer s3cret-auth", "Authorization: ***"],
		['{"password":"s3cret-json","user":"u"}', '{"password":"***","user":"u"}'],
		["password=s3cret-dsn host=h", "password=*** host=h"],
	])("T-HOK-36: %s", (text, expected) => {
		expect(redactText(text)).toBe(expected);
	});

	it("T-HOK-36: hides a private key and the known secrets of a component", () => {
		const pem = "-----BEGIN PRIVATE KEY-----\ns3cret-pem\n-----END PRIVATE KEY-----";
		expect(redactText(`bad key ${pem}`)).not.toContain("s3cret");
		expect(redactText("driver says s3cret-known", ["s3cret-known", ""])).toBe("driver says ***");
	});

	it("T-HOK-36: hides headers, options and connect params of an object, nothing else", () => {
		const value = {
			headers: {
				Authorization: "Bearer s3cret-1",
				Cookie: "s3cret-2",
				"Set-Cookie": ["s3cret-3"],
				"X-Api-Key": "s3cret-4",
				Accept: "text/plain",
			},
			options: { user: "u", password: "s3cret-5", tls: { cert: "public", key: "s3cret-6" } },
			params: { token: "s3cret-7", room: "a" },
			message: { key: "order-1", url: "postgres://u:s3cret-8@h/db" },
		};
		expect(redactValue(value)).toEqual({
			headers: { Authorization: "***", Cookie: "***", "Set-Cookie": "***", "X-Api-Key": "***", Accept: "text/plain" },
			options: { user: "u", password: "***", tls: { cert: "public", key: "***" } },
			params: { token: "***", room: "a" },
			message: { key: "order-1", url: "postgres://u:***@h/db" },
		});
		expect(value.options.password).toBe("s3cret-5");
	});

	it("T-HOK-36: hides them inside of Map, Set and Error, which stay what they are", () => {
		const tls = new Map<unknown, unknown>([
			["cert", "public"],
			["key", "s3cret-1"],
		]);
		const cause = new Map([["token", "s3cret-2"]]);
		const error = Object.assign(new RangeError("password=s3cret-3", { cause }), { config: { password: "s3cret-4" } });
		const value = { tls, users: new Set([{ password: "s3cret-5" }]), error, plain: new Map([["key", "order-1"]]) };
		const copy = redactValue(value);

		expect(inspect(copy, { depth: 9 })).not.toContain("s3cret");
		expect(copy).toMatchObject({
			tls: new Map([
				["cert", "public"],
				["key", "***"],
			]),
			users: new Set([{ password: "***" }]),
			plain: new Map([["key", "order-1"]]),
			error: { name: "RangeError", message: "password=***", config: { password: "***" } },
		});
		expect(copy).toHaveProperty("error", expect.any(RangeError));
		expect(copy).toHaveProperty("error.cause", new Map([["token", "***"]]));
		expect(error.config.password).toBe("s3cret-4");
		// A text shows no name for the value of an entry
		expect(describeValue(tls)).not.toContain("s3cret");
	});

	it("T-HOK-36: messages, details and warnings show no secret", () => {
		const details = {
			component: "db",
			componentType: "DataSource",
			address: "postgres://user:s3cret-a@h/db",
			reason: 'connect failed with {"password": "s3cret-b"}',
			received: { headers: { authorization: "s3cret-c" } },
			token: "s3cret-d",
		};
		const error = createError("ERR_CONNECT", details);
		const warning = createWarning("WARN_REPORTER_FAILED", { reporter: "x", method: "y", ...details });
		const invalid = createError("ERR_INVALID_OPTION", { owner: "x", path: "y", expected: "z", received: details });
		const output = [error, warning, invalid].map((it) => it.message + JSON.stringify(it.details)).join();

		expect(output).not.toContain("s3cret");
		expect(error.message).toContain("postgres://user:***@h/db");
		expect(new TesturioError("amqp://u:s3cret-e@h").message).toBe("amqp://u:***@h");
	});
});

describe("place", () => {
	const place = {
		testCase: "login",
		step: 3,
		steps: 5,
		stepName: 'waitResponse("getUser")',
		componentType: "Client",
		component: "api",
		sourceLocation: "tests/login.test.ts:12:5",
	};
	const line = '  At: test case "login", step 3/5 waitResponse("getUser"), Client "api", tests/login.test.ts:12:5';

	it("T-HOK-37: is added once", () => {
		const error = createError("ERR_NOT_CONNECTED", { component: "api", componentType: "AsyncClient", method: "send" });
		const { message } = error;
		addPlace(error, place);
		addPlace(error, { testCase: "outer layer" });

		expect(error.message).toBe(`${message}\n${line}`);
		expect(error.stack).toContain(line);
		expect(Object.keys(error)).not.toContain("place");
	});

	it("T-HOK-37: keeps the first line of a foreign error and leaves out what is unknown", () => {
		const error = new RangeError("too far");
		expect(addPlace(error, { testCase: "login", step: 1 })).toBe(error);
		expect(error.message).toBe('too far\n  At: test case "login", step 1');
		expect(addPlace(Object.freeze(new Error("frozen")), place).message).toBe("frozen");
	});
});
