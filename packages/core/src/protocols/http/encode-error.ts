/**
 * Bodies that cannot be sent as they are, and what to send instead.
 */

import { types } from "node:util";
import { createError } from "../../errors/create-error";
import { describeValue } from "../../errors/shorten";
import type { CodecError } from "../../errors/testurio-error";
import { isPlainObject } from "../../web-values";

interface Problem {
	reason: string;
	/** What to do instead */
	hint?: string;
	/** What encodes the body. Default: "json" */
	codec?: string;
}

export function encodeError(body: unknown, { reason, hint, codec = "json" }: Problem, cause?: unknown): CodecError {
	const details = { codec, reason, actual: describeValue(body), hint };
	return createError("ERR_ENCODE", details, { cause: cause ?? new Error(reason) });
}

/** The first object in a body that JSON turns into `{}` without a word, although it is no empty object */
export function findLost(body: unknown): Problem | undefined {
	const places = new Map<unknown, string>();
	let lost: Problem | undefined;
	JSON.stringify(body, function (this: unknown, name: string, value: unknown) {
		const parent = places.get(this);
		const place = parent === undefined ? "body" : Array.isArray(this) ? `${parent}[${name}]` : `${parent}.${name}`;
		if (typeof value !== "object" || value === null) return value;
		// What toJSON() returns is not the object that the user knows, but it is what gets lost
		if (!lost && isLost(value)) lost = describeLost(value, place);
		if (!places.has(value)) places.set(value, place);
		return value;
	});
	return lost;
}

function isLost(value: object): boolean {
	if (Object.keys(value).length > 0 || Array.isArray(value) || isPlainObject(value)) return false;
	return !types.isTypedArray(value) && !types.isBoxedPrimitive(value);
}

/** What to write for the classes that hold their content in another way than fields */
const FIXES: Record<string, string> = {
	Map: "write Object.fromEntries(map).",
	Set: "write Array.from(set).",
	Promise: "await it first.",
	Error: "write its message.",
	RegExp: "write its source.",
	URLSearchParams: "write its text, or make it the whole body.",
};
const WHOLE_BODY = new Set(["FormData", "Blob", "File", "ArrayBuffer", "DataView", "ReadableStream"]);

function describeLost(value: object, place: string): Problem {
	const name = types.isNativeError(value) ? "Error" : value.constructor?.name || "object";
	const byName = WHOLE_BODY.has(name) ? "make it the whole body, or a field of a FormData." : FIXES[name];
	const hint = byName ?? "write an object with the fields, or give its class toJSON().";
	return { reason: `JSON would lose the ${name} at ${place} and send {}`, hint };
}
