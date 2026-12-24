/**
 * The query of a request: a text, or an object of values.
 */

import type { HttpQuery } from "./http.types";

function isPlain(value: unknown): boolean {
	return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

/** undefined means that the value is not sent */
export function isQueryValue(value: unknown): boolean {
	return value === undefined || isPlain(value) || (Array.isArray(value) && value.every(isPlain));
}

/** A list is sent as one pair for each value: `id=1&id=2` */
export function queryText(query: string | HttpQuery | URLSearchParams = ""): string {
	if (typeof query === "string") return query;
	if (query instanceof URLSearchParams) return query.toString();
	const params = new URLSearchParams();
	for (const [name, value] of Object.entries(query)) {
		if (value === undefined) continue;
		for (const item of Array.isArray(value) ? value : [value]) params.append(name, String(item));
	}
	return params.toString();
}
