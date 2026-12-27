/**
 * Checks of the messages that the user wrote, before anything of them is sent.
 */

import { isObject } from "../../errors/checks";
import { describeValue } from "../../errors/shorten";
import { CodecError } from "../../errors/testurio-error";
import type { SchemaLike } from "../../validation";
import type { InvalidPart } from "../base";
import { noteAnswerWork } from "../base/answer-work";
import { toHeaderList } from "./headers";
import type { HttpHeaders, HttpResponse } from "./http.types";
import { encodeContent } from "./proxy";
import { isQueryValue, queryValues } from "./query";
import { compilePath, fieldsOfSchema, METHOD, routeOfSchema } from "./routes";
import { stopOf } from "./web-body";
import type { EncodedResponse } from "./wire.types";

/** Statuses whose responses never have a body */
const WITHOUT_BODY = new Set([204, 205, 304]);

export function checkRequest(request: unknown): InvalidPart | undefined {
	if (!isObject(request)) return { expected: "an object with method and path", received: describeValue(request) };
	const { method, path, query, headers } = request;
	if (typeof method !== "string" || !METHOD.test(method)) {
		return { part: "method", expected: 'a method like "GET"', received: describeValue(method) };
	}
	if (typeof path !== "string" || !/^(?:\/|\*$|https?:\/\/)/i.test(path)) {
		return { part: "path", expected: "a text that starts with /", received: describeValue(path) };
	}
	return checkQuery(query) ?? checkHeaders(headers);
}

function checkQuery(query: unknown): InvalidPart | undefined {
	if (query === undefined || typeof query === "string" || query instanceof URLSearchParams) return undefined;
	if (!isObject(query)) {
		return { part: "query", expected: "a text or an object of values", received: describeValue(query) };
	}
	const wrong = Object.keys(query).find((name) => !isQueryValue(query[name]));
	if (wrong === undefined) return undefined;
	const expected = "a text, a number, true, false or a list of them";
	return { part: `query.${wrong}`, expected, received: describeValue({ [wrong]: query[wrong] }) };
}

function checkHeaders(headers: unknown): InvalidPart | undefined {
	if (headers === undefined) return undefined;
	if (!isObject(headers)) return { part: "headers", expected: "an object", received: describeValue(headers) };
	for (const [name, value] of Object.entries(headers)) {
		// With its name, so that a secret is not shown
		const wrong = { part: `headers.${name}`, received: describeValue({ [name]: value }) };
		if (!isQueryValue(value)) return { ...wrong, expected: "a text or a list of texts" };
		try {
			toHeaderList({ [name]: value } as HttpHeaders);
		} catch (cause) {
			return { ...wrong, expected: "a name and a value that HTTP allows", cause };
		}
	}
	return undefined;
}

/** Answers that were checked, so that a body is encoded once */
const encoded = new WeakMap<object, EncodedResponse>();

export function checkAnswer(answer: unknown): InvalidPart | undefined {
	if (!isObject(answer)) return { expected: "an object { code, headers, body }", received: describeValue(answer) };
	const { code, headers, body } = answer;
	if (!isStatus(code)) {
		return { part: "code", expected: "a whole number from 100 to 599", received: describeValue(code) };
	}
	const wrong = checkHeaders(headers);
	if (wrong) return wrong;
	try {
		const response = encode({ code, headers: headers as HttpHeaders, body });
		encoded.set(answer, response);
		if (response.body instanceof Promise) {
			noteAnswerWork(answer, { done: response.body, stop: stopOf(response.body) });
		}
		return undefined;
	} catch (cause) {
		// It says what to do
		if (cause instanceof CodecError && cause.details.hint !== undefined) throw cause;
		return { part: "body", expected: "a value that can be sent as JSON", received: describeValue(body), cause };
	}
}

function isStatus(code: unknown): code is number {
	return Number.isInteger(code) && Number(code) >= 100 && Number(code) <= 599;
}

function encode({ code, headers, body }: HttpResponse): EncodedResponse {
	return { status: code, ...encodeContent({ headers, body: WITHOUT_BODY.has(code) ? undefined : body }) };
}

/** The bytes of an answer of the user */
export function encodeResponse(response: HttpResponse): EncodedResponse {
	const known = encoded.get(response);
	encoded.delete(response);
	return known ?? encode(response);
}

// ─── Schemas ───

/**
 * A request as schemas describe it: the path template instead of the path, the query as an object with
 * values of the types that the schema wants, and headers in the case of the schema.
 */
export function requestForSchema(schema: SchemaLike | undefined, request: unknown): unknown {
	const fields = fieldsOfSchema(schema);
	if (!fields || !isObject(request)) return request;
	const { path, query, headers } = request;
	const view = { ...request };

	const template = routeOfSchema(schema).path;
	if (template !== undefined && typeof path === "string" && isPathOf(template, path)) view.path = template;

	const queryFields = fieldsOfSchema(fields.query);
	if (queryFields && (typeof query === "string" || isObject(query))) {
		const values = typeof query === "string" ? queryValues(query) : query;
		const isEmpty = Object.keys(values).length === 0;
		view.query = isEmpty && accepts(fields.query, undefined) ? undefined : typedQuery(values, queryFields);
	}
	const headerFields = fieldsOfSchema(fields.headers);
	if (headerFields && isObject(headers)) view.headers = withNamesOf(headerFields, headers);
	return view;
}

/** The result of a schema with the real path instead of the template, and with the parameters of the path */
export function requestFromSchema(schema: SchemaLike | undefined, result: unknown, request: unknown): unknown {
	const template = routeOfSchema(schema).path;
	if (!isObject(result) || !isObject(request) || template === undefined || result.path !== template) return result;
	const { path, params } = request;
	return { ...(params !== undefined && { params }), ...result, path };
}

function isPathOf(template: string, path: string): boolean {
	if (!template.includes("{")) return false;
	try {
		return compilePath(template)(path) !== undefined;
	} catch {
		return false;
	}
}

function accepts(schema: unknown, value: unknown): boolean {
	if (!isObject(schema) || typeof schema.parse !== "function") return false;
	try {
		schema.parse(value);
		return true;
	} catch {
		return false;
	}
}

/** Everything in a query is text. A value becomes a number, true, false or a list where its schema wants that. */
function typedQuery(query: Record<string, unknown>, fields: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(query).map(([name, value]) => {
			const texts = Array.isArray(value) ? value : [value];
			if (!texts.every((text) => typeof text === "string")) return [name, value];
			const values = texts.map(plainValue);
			const candidates = Array.isArray(value) ? [value, values] : [value, values[0], texts, values];
			return [name, candidates.find((candidate) => accepts(fields[name], candidate)) ?? value];
		})
	);
}

function plainValue(text: string): unknown {
	if (text === "true" || text === "false") return text === "true";
	return text.trim() !== "" && Number.isFinite(Number(text)) ? Number(text) : text;
}

function withNamesOf(fields: Record<string, unknown>, headers: Record<string, unknown>): Record<string, unknown> {
	const names = new Map(Object.keys(fields).map((name) => [name.toLowerCase(), name]));
	return Object.fromEntries(
		Object.entries(headers).map(([name, value]) => [names.get(name.toLowerCase()) ?? name, value])
	);
}
