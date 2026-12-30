/**
 * Runs validate() of a hook, the same for every component.
 */

import { isDeepStrictEqual } from "node:util";
import { isObject } from "../../errors/checks";
import { createError } from "../../errors/create-error";
import type { ErrorDetails } from "../../errors/render";
import { describeValue } from "../../errors/shorten";
import { ValidationError } from "../../errors/testurio-error";
import { isThenable } from "../../execution/handler-watch";
import type { SchemaLike } from "../../validation";
import { isPlainObject } from "../../web-values";
import { readThrown } from "./user-function";

export interface PayloadCheck {
	/** Component, its type, the operation and the direction; `kind` when it is not a validate() */
	place: ErrorDetails;
	/** Schema of the call, or the registered one */
	schema: SchemaLike | undefined;
	/** Names that have a schema, for the message when there is none */
	known: readonly string[];
	/** For validate(): the schema gets a copy, so that its functions cannot write into the message */
	isStep?: boolean;
}

/**
 * Only checks: what `parse()` returns is not used, so the message stays as it is.
 *
 * @returns nothing, or a promise when `parse()` has given one
 */
export function validatePayload(
	value: unknown,
	{ place, schema, known, isStep }: PayloadCheck
): undefined | Promise<void> {
	if (!schema) throw createError("ERR_NO_SCHEMA", { ...place, known: known.length > 0 ? [...known] : "none" });
	const failed = (cause: unknown): never => {
		throw validationError(cause, value, place);
	};
	try {
		const result = schema.parse(isStep ? copyOf(value) : value);
		if (!isThenable(result)) return undefined;
		return Promise.resolve(result).then(() => {}, failed);
	} catch (cause) {
		return failed(cause);
	}
}

/**
 * structuredClone() where it gives the same value. It cannot copy a function, a form or a stream, and makes another kind
 * of object of a Buffer and of an object of a class. Such a value stays as it is, and what is around it is copied.
 */
export function copyOf(value: unknown, seen = new Map<unknown, unknown>()): unknown {
	if (typeof value !== "object" || value === null) return value;
	if (seen.has(value)) return seen.get(value);
	const clone = sameClone(value);
	const isPlain = Array.isArray(value) || isPlainObject(value);
	if (clone || !isPlain) {
		seen.set(value, clone ?? value);
		return clone ?? value;
	}
	const copy: object = Array.isArray(value) ? new Array(value.length) : Object.create(Object.getPrototypeOf(value));
	seen.set(value, copy);
	for (const key of Reflect.ownKeys(value)) {
		if (!Object.prototype.propertyIsEnumerable.call(value, key)) continue;
		const field = { writable: true, enumerable: true, configurable: true };
		Reflect.defineProperty(copy, key, { ...field, value: copyOf(Reflect.get(value, key), seen) });
	}
	return copy;
}

function sameClone(value: object): object | undefined {
	try {
		const clone = structuredClone(value);
		return isDeepStrictEqual(clone, value) ? clone : undefined;
	} catch {
		return undefined;
	}
}

export function validationError(cause: unknown, value: unknown, place: ErrorDetails): ValidationError {
	if (cause instanceof ValidationError) return cause;
	const details = { kind: "Validation", ...place, issues: describeIssues(cause), actual: describeValue(value) };
	return createError("ERR_VALIDATION", details, { cause });
}

/** Path and text of every issue where the schema library lists them, as zod and valibot do */
export function describeIssues(cause: unknown): string | string[] {
	const issues = typeof cause === "object" && cause !== null && "issues" in cause ? cause.issues : undefined;
	if (!Array.isArray(issues) || issues.length === 0) return readThrown(cause).text;
	return issues.map((issue: unknown) => {
		if (!isObject(issue)) return describeValue(issue);
		const path = Array.isArray(issue.path) ? issue.path.map(describeKey).join(".") : "";
		return `${path ? `${path}: ` : ""}${String(issue.message)}`;
	});
}

/** zod lists keys, valibot objects with a key */
function describeKey(item: unknown): string {
	return String(isObject(item) ? item.key : item);
}
