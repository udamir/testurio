/**
 * The query of a request: a client gives a text or an object of values, a server hook gets an object.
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

/** The values as a server hook gets them */
export function queryValues(query: string): Record<string, string | string[]> {
	const params = new URLSearchParams(query);
	const entries = [...new Set(params.keys())].map((name) => {
		const texts = params.getAll(name);
		return [name, texts.length > 1 ? texts : texts[0]] as const;
	});
	return Object.fromEntries(entries);
}
