/**
 * Routes: method and path template (`/users/{id}`) of a hook.
 */

import { match, type Token } from "path-to-regexp";
import { isObject } from "../../errors/checks";
import { createError } from "../../errors/create-error";
import type { SchemaLike } from "../../validation";
import type { MessageMatcher } from "../base";
import type { HttpRequest } from "./http.types";

export interface Route {
	method: string;
	path: string;
}

/** The path parameters of a path that matches, or undefined */
export type PathMatcher = (path: string) => Record<string, string> | undefined;

/** A path in which `encodeURI()` changes nothing, the usual case */
const PLAIN_PATH = /^[\w\-.!~*'();/:@&=+$,]*$/;
/** Token of RFC 9110 */
export const METHOD = /^[!#$%&'*+\-.^_`|~\w]+$/;

function encodeSegment(text: string): string {
	return encodeURI(text).replace(/[/?#]/g, encodeURIComponent);
}

function encodePath(path: string): string | undefined {
	if (PLAIN_PATH.test(path)) return path;
	try {
		return path
			.split("/")
			.map((segment) => encodeSegment(decodeURIComponent(segment)))
			.join("/");
	} catch {
		return undefined;
	}
}

let lastPath: { path: string; encoded: string | undefined } = { path: "", encoded: "" };

/**
 * One form for all spellings of a path: `/café`, `/caf%C3%A9` and `/caf%c3%a9` are the same.
 * undefined when its encoding is broken.
 */
export function normalPath(path: string): string | undefined {
	// All hooks of a server ask for the path of the same request
	if (lastPath.path !== path) lastPath = { path, encoded: encodePath(path) };
	return lastPath.encoded;
}

/** Type of a request for the hooks of a server */
export function requestType({ method, path }: Route): string {
	return `${method} ${normalPath(path) ?? path}`;
}

/** Text and parameters of a template take turns; throws with the reason when it is no template */
function templateTokens(path: string): Token[] {
	if (!path.startsWith("/")) throw new Error("the path must start with /");
	const names = new Set<string>();
	const parts = path.split(/(\{[^{}]*\})/);
	return parts.flatMap((part, index): Token[] => {
		if (index % 2 === 0) {
			const isBetween = index > 0 && index < parts.length - 1;
			if (!part && isBetween) throw new Error("two parameters need a text between them");
			if (/[{}]/.test(part)) throw new Error("a brace of the path has no counterpart");
			return part ? [{ type: "text", value: normalPath(part) ?? encodeURI(part) }] : [];
		}
		const name = part.slice(1, -1).trim();
		if (!name) throw new Error("a parameter has no name");
		if (names.has(name)) throw new Error(`the parameter {${name}} is there twice`);
		names.add(name);
		return [{ type: "param", name }];
	});
}

function decodeParam(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

/** Compile a path template. Upper and lower case and a slash at the end count. */
export function compilePath(path: string): PathMatcher {
	return compileTokens(templateTokens(path));
}

function compileTokens(tokens: Token[]): PathMatcher {
	const find = match<Record<string, string>>({ tokens }, { sensitive: true, trailing: false, decode: decodeParam });
	return (requested) => {
		const found = find(normalPath(requested) ?? requested);
		return found ? { ...found.params } : undefined;
	};
}

/** Compares texts. The path is asked first, because it tells most requests apart. */
function literalMatcher(method: string, path: string): MessageMatcher<HttpRequest> {
	const normal = normalPath(path);
	const isMatch = (_: string, request: HttpRequest) =>
		normal !== undefined && normalPath(request.path) === normal && request.method.toUpperCase() === method;
	return Object.assign(isMatch, { messageTypes: [requestType({ method, path })] });
}

/**
 * The matcher of a hook. It writes the path parameters into the request that it accepts, so a route
 * lives exactly as long as its hook, and hooks with different names for a parameter all get theirs.
 *
 * Its `messageTypes` tell which requests a path without parameters can match, see `requestType()`. With
 * parameters `typePrefix` has the segments before the first one.
 */
export function createRouteMatcher(operation: string, route: Route): MessageMatcher<HttpRequest> {
	const { path } = route;
	const method = route.method.toUpperCase();
	const invalid = (cause: unknown) => {
		const reason = cause instanceof Error ? cause.message : String(cause);
		return createError("ERR_INVALID_ROUTE", { operation, method, path, reason }, { cause });
	};
	if (!METHOD.test(method)) throw invalid(new Error("the method is not valid"));

	try {
		const tokens = templateTokens(path);
		if (!tokens.some(({ type }) => type === "param")) return literalMatcher(method, path);
		const find = compileTokens(tokens);
		const isMatch = (_: string, request: HttpRequest) => {
			// Nobody can tell what a path with a broken encoding means
			if (request.method.toUpperCase() !== method || normalPath(request.path) === undefined) return false;
			const params = find(request.path);
			if (params) request.params = { ...request.params, ...params };
			return params !== undefined;
		};
		const [start] = tokens;
		const text = start.type === "text" ? start.value : "/";
		return Object.assign(isMatch, { typePrefix: `${method} ${text.slice(0, text.lastIndexOf("/") + 1)}` });
	} catch (cause) {
		throw invalid(cause);
	}
}

/** Value of a literal in a schema object, `z.object({ method: z.literal("GET") })` */
function literal(schema: SchemaLike | undefined, field: string): string | undefined {
	const shape: unknown = schema && "shape" in schema ? schema.shape : undefined;
	if (typeof shape !== "object" || shape === null) return undefined;
	const entry: unknown = Object.entries(shape).find(([name]) => name === field)?.[1];
	if (typeof entry !== "object" || entry === null) return undefined;
	try {
		return "value" in entry && typeof entry.value === "string" ? entry.value : undefined;
	} catch {
		// zod throws when a literal has more than one value
		return undefined;
	}
}

/**
 * What the schemas of zod 4 have in `_zod.def`. Their JSON Schema is not enough: it does not show `z.preprocess()` and
 * `z.coerce`, and the schemas of `zod/mini` have none.
 */
export function definitionOf(schema: unknown): Record<string, unknown> {
	const inner = isObject(schema) ? schema._zod : undefined;
	return isObject(inner) && isObject(inner.def) ? inner.def : {};
}

/** Throws for a schema without an end: a getter can make a new one each time. No schema of a message is as deep as this. */
export function checkDepth(depth: number): void {
	if (depth > 100) throw new Error("the schema has no end");
}

/**
 * The fields of an object schema, also when it is optional, has a default, is converted or is a part of `.and()`.
 * undefined for one that cannot be read.
 */
export function fieldsOfSchema(schema: unknown): Record<string, unknown> | undefined {
	try {
		return readFields(schema, 0);
	} catch {
		// It runs code of the user, for example that of a getter
		return undefined;
	}
}

function readFields(schema: unknown, depth: number): Record<string, unknown> | undefined {
	checkDepth(depth);
	if (!isObject(schema)) return undefined;
	if (isObject(schema.shape)) return schema.shape;
	if (typeof schema.unwrap === "function") return readFields(schema.unwrap(), depth + 1);
	const { type, in: input, left, right } = definitionOf(schema);
	if (type === "pipe") return readFields(input, depth + 1);
	if (type !== "intersection") return undefined;
	const [ofLeft, ofRight] = [readFields(left, depth + 1), readFields(right, depth + 1)];
	if (!ofLeft || !ofRight) return ofLeft ?? ofRight;
	const names = Object.keys(ofRight).filter((name) => Object.hasOwn(ofLeft, name));
	const shared = names.map((name) => [name, bothOf(ofLeft[name], ofRight[name])]);
	return { ...ofLeft, ...ofRight, ...Object.fromEntries(shared) };
}

/** A field that both sides of `.and()` have */
function bothOf(left: unknown, right: unknown) {
	const parse = (value: unknown) => {
		for (const side of [left, right]) if (isObject(side) && typeof side.parse === "function") side.parse(value);
		return value;
	};
	return { parse, _zod: { def: { type: "intersection", left, right } } };
}

/** Method and path that the request schema of an operation has as literals */
export function routeOfSchema(request: SchemaLike | undefined): Partial<Route> {
	return { method: literal(request, "method"), path: literal(request, "path") };
}
