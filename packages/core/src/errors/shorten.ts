/**
 * Short texts of values for messages.
 */

import { safeStringify } from "../components/base/expect/safe-stringify";
import { isSecretField, redactText } from "./redact";

export const MAX_VALUE_LENGTH = 200;
const MAX_LIST_ENTRIES = 5;

export function shorten(text: string, limit = MAX_VALUE_LENGTH): string {
	return text.length > limit ? `${text.slice(0, limit - 3)}...` : text;
}

/** A value as a short text without secrets: texts in quotes, everything else as in the messages of expect() */
export function describeValue(value: unknown, limit = MAX_VALUE_LENGTH): string {
	if (typeof value === "string") return `"${shorten(redactText(value.slice(0, limit * 10)), limit - 2)}"`;
	if (typeof value === "bigint") return `${value}n`;
	if (typeof value === "function") return "a function";
	// JSON knows neither NaN nor Infinity
	if (typeof value !== "object" || value === null) return shorten(String(value), limit);
	return shorten(redactText(safeStringify(value, { maxBytes: limit, hide: isSecretField })), limit);
}

/** "a, b, c, d, e and 2 more". `total` is the full number when `items` holds only the first ones. */
export function shortList(items: readonly string[], total = items.length): string {
	const shown = items.slice(0, MAX_LIST_ENTRIES);
	const rest = total - shown.length;
	return shown.join(", ") + (rest > 0 ? ` and ${rest} more` : "");
}
