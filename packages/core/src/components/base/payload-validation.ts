/**
 * Runs validate() of a hook, the same for every component.
 */

import { isObject } from "../../errors/checks";
import { createError } from "../../errors/create-error";
import type { ErrorDetails } from "../../errors/render";
import { describeValue } from "../../errors/shorten";
import { ValidationError } from "../../errors/testurio-error";
import type { SchemaLike } from "../../validation";
import { readThrown } from "./user-function";

export interface PayloadCheck {
	/** Component, its type, the operation and the direction */
	place: ErrorDetails;
	/** Schema of the call, or the registered one */
	schema: SchemaLike | undefined;
	/** Names that have a schema, for the message when there is none */
	known: readonly string[];
	/** Who asked for the check. Default: "Validation", the validate() of a hook */
	kind?: string;
}

export function validatePayload(value: unknown, { place, schema, known, kind = "Validation" }: PayloadCheck): unknown {
	if (!schema) throw createError("ERR_NO_SCHEMA", { ...place, known: known.length > 0 ? [...known] : "none" });
	try {
		return schema.parse(value);
	} catch (cause) {
		if (cause instanceof ValidationError) throw cause;
		const details = { ...place, kind, issues: describeIssues(cause), actual: describeValue(value) };
		throw createError("ERR_VALIDATION", details, { cause });
	}
}

/** Path and text of every issue where the schema library lists them, as zod and valibot do */
function describeIssues(cause: unknown): string | string[] {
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
