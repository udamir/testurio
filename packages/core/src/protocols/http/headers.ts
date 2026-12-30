/**
 * Headers: lists as they are on the connection, records for the hooks of the user.
 */

import { validateHeaderName, validateHeaderValue } from "node:http";
import type { HttpHeaders } from "./http.types";
import type { HeaderList } from "./wire.types";

/** They belong to one connection and are not sent on, RFC 9110 7.6.1 */
const HOP_BY_HOP = [
	"connection",
	"proxy-connection",
	"keep-alive",
	"te",
	"trailer",
	"transfer-encoding",
	"upgrade",
	"proxy-authenticate",
	"proxy-authorization",
];

export function getHeader(headers: HeaderList, name: string): string | undefined {
	return headers.find((header) => header[0].toLowerCase() === name)?.[1];
}

export function withoutHeaders(headers: HeaderList, names: Iterable<string>): HeaderList {
	const removed = new Set(names);
	return headers.filter(([name]) => !removed.has(name.toLowerCase()));
}

/** Headers of the user as a list. Names that differ only in case are one header, the last one counts. */
export function toHeaderList(headers: HttpHeaders = {}): HeaderList {
	const byName = new Map<string, Array<[string, string]>>();
	for (const [name, value] of Object.entries(headers)) {
		if (value === undefined) continue;
		validateHeaderName(name);
		const lines = (Array.isArray(value) ? value : [value]).map((item): [string, string] => [name, String(item)]);
		for (const line of lines) validateHeaderValue(...line);
		byName.set(name.toLowerCase(), lines);
	}
	return [...byName.values()].flat();
}

/** Headers for hooks as node:http joins them: names in lower case, `set-cookie` always as an array */
export function toHeaderRecord(headers: HeaderList): Record<string, string | string[]> {
	const values = new Map<string, string>();
	const cookies: string[] = [];
	for (const [originalName, value] of headers) {
		const name = originalName.toLowerCase();
		const known = values.get(name);
		if (name === "set-cookie") cookies.push(value);
		else values.set(name, known === undefined ? value : `${known}${name === "cookie" ? "; " : ", "}${value}`);
	}
	return { ...Object.fromEntries(values), ...(cookies.length > 0 && { "set-cookie": cookies }) };
}

/** Without the headers of the connection, also those that the `Connection` header names */
export function endToEnd(headers: HeaderList): HeaderList {
	const named = headers
		.filter(([name]) => name.toLowerCase() === "connection")
		.flatMap(([, value]) => value.split(",").map((token) => token.trim().toLowerCase()));
	return withoutHeaders(headers, [...HOP_BY_HOP, ...named]);
}

/**
 * Headers of a request that a proxy sends on. The server has answered `Expect`.
 *
 * @param keepHost - The backend has another host, so without it the client writes that one
 */
export function forwardedHeaders(headers: HeaderList, keepHost = false): HeaderList {
	return withoutHeaders(endToEnd(headers), keepHost ? ["expect"] : ["host", "expect"]);
}

/** The same for a request that asks for a WebSocket */
export function upgradeHeaders(headers: HeaderList, keepHost?: boolean): HeaderList {
	return [...forwardedHeaders(headers, keepHost), ["Connection", "Upgrade"], ["Upgrade", "websocket"]];
}

/** Apply what a hook changed between two records. All other headers keep their case, order and repetition. */
export function changeHeaders(headers: HeaderList, before: HttpHeaders, after: HttpHeaders = {}): HeaderList {
	const list = toHeaderList(after);
	const next = toHeaderRecord(list);
	const names = new Set([...Object.keys(before), ...Object.keys(next)]);
	const changed = [...names].filter((name) => String(before[name]) !== String(next[name]));
	if (changed.length === 0) return headers;
	const isChanged = new Set(changed);
	return [...withoutHeaders(headers, changed), ...list.filter(([name]) => isChanged.has(name.toLowerCase()))];
}
