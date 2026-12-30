/**
 * Errors of Playwright: without colours, and without text that a test has typed.
 */

import { stripVTControlCharacters } from "node:util";
import { createError, driverText, type ErrorDetails, isObject, plainValue } from "testurio/internal";
import type { BrowserOptions } from "./types.js";

const HIDDEN = "***";
/** Shorter texts are hidden only where they stand alone: they may be a part of a normal word */
const MIN_LENGTH = 6;

/**
 * Playwright writes typed text into its log, one entry for each action. A text with line breaks ends where the next
 * entry, the stack or nothing follows.
 */
const TYPED_IN_LOG = /\b(fill|type|pressSequentially)\("[\s\S]*?"\)(?=\s*(?:\n\s*(?:- |\d+ × |at )|$))/g;
/** The element as the log shows it. Some frameworks write what was typed into its attribute. */
const VALUE_IN_LOG = /(\bresolved to <[^\n]*? value=)"[^"\n]*"/g;
/** What is left of a failed check whose values are secret */
const PLAIN_LINE = /^(?:expect\(|Locator:|Timeout:)/;
/** They repeat the log or the text of the page */
const REPEATED = ["log", "ariaSnapshot"];

/** The end of a text that Playwright or a message has cut */
const CUT = /…|\n?\.\.\./g;
/** Less of a secret before such an end tells nothing, and may be a part of a normal word */
const MIN_CUT = 3;

export interface Clean {
	(text: string): string;
	/** False: nothing secret was typed, only the log of Playwright has something to hide */
	readonly hasTexts: boolean;
}

/** The ways in which an address, JSON, the log of Playwright and its preview of an element write a text */
function formsOf(text: string): string[] {
	const plain = text.toWellFormed();
	const url = new URL("http://localhost");
	url.search = plain;
	url.hash = plain;
	const form = new URLSearchParams([["", plain]]).toString().slice(1);
	const html = plain.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
	const json = JSON.stringify(text).slice(1, -1);
	const line = plain.replaceAll("\n", "↵").replaceAll("\t", "⇆");
	const forms = [text, json, html, line, encodeURIComponent(plain), form, url.search.slice(1), url.hash.slice(1)];
	// An address loses line breaks, and what is left may be a normal word
	return forms.filter((one) => one.length >= text.length);
}

/** The start of a secret before the place where the text was cut */
function hideCut(text: string, form: string): string {
	let result = text;
	for (const { index: end } of [...text.matchAll(CUT)].reverse()) {
		let start = result.indexOf(form[0], Math.max(0, end - form.length + 1));
		while (start >= 0 && !form.startsWith(result.slice(start, end))) start = result.indexOf(form[0], start + 1);
		if (start >= 0 && end - start >= MIN_CUT) result = result.slice(0, start) + HIDDEN + result.slice(end);
	}
	return result;
}

/** What stands around a text that stands alone: quotes, or the value of a query */
const ALONE = [['"', '"'], ...["&", "#", '"', " ", "\n"].map((end) => ["=", end])];

function hideShort(text: string, form: string): string {
	const plain = text.endsWith(`=${form}`) ? text.slice(0, -form.length) + HIDDEN : text;
	return ALONE.reduce((result, [start, end]) => result.replaceAll(start + form + end, start + HIDDEN + end), plain);
}

/** Hides these texts, and what Playwright writes about typing */
export function cleaner(texts: Iterable<string>): Clean {
	const known = new Map<string, boolean>();
	for (const text of texts) {
		for (const form of text ? formsOf(text) : []) known.set(form, text.length < MIN_LENGTH);
	}
	const sorted = [...known].sort(([a], [b]) => b.length - a.length);
	const clean = (text: string) => {
		const plain = stripVTControlCharacters(text)
			.replace(TYPED_IN_LOG, `$1("${HIDDEN}")`)
			.replace(VALUE_IN_LOG, `$1"${HIDDEN}"`);
		return sorted.reduce((result, [form, isShort]) => {
			if (result === form) return HIDDEN;
			return isShort ? hideShort(result, form) : hideCut(result.replaceAll(form, HIDDEN), form);
		}, plain);
	};
	return Object.assign(clean, { hasTexts: sorted.length > 0 });
}

/** Changes each entry and field in its place */
function changeAll(holder: object, change: (value: unknown, name?: string) => unknown): void {
	if (ArrayBuffer.isView(holder)) return;
	if (holder instanceof Map) {
		const entries = [...holder];
		holder.clear();
		for (const [key, value] of entries) holder.set(change(key), change(value));
	}
	if (holder instanceof Set) {
		const values = [...holder];
		holder.clear();
		for (const value of values) holder.add(change(value));
	}
	const hidden = holder instanceof Error ? ["message", "stack", "cause", "errors"] : [];
	for (const name of new Set([...Object.keys(holder), ...hidden])) {
		const value: unknown = Reflect.get(holder, name);
		const changed = change(value, name);
		if (changed !== value) Reflect.set(holder, name, changed);
	}
}

/** @returns Whether it has held a text to hide. The core has hidden those that it knows while it copied. */
function cleanCopy(copy: object, clean: Clean, seen = new Set<object>()): boolean {
	if (seen.has(copy)) return false;
	seen.add(copy);
	let hasFound = false;
	changeAll(copy, (value) => {
		if (typeof value === "string") {
			const cleaned = clean(value);
			hasFound ||= cleaned.includes(HIDDEN);
			return cleaned;
		}
		if (typeof value === "object" && value !== null && cleanCopy(value, clean, seen)) hasFound = true;
		return value;
	});
	return hasFound;
}

/**
 * The same value, or a copy without the texts when it holds one: the original belongs to the test. Only what a report
 * shows of it is read, because the objects of Playwright hold the whole browser.
 */
function cleanValue(value: unknown, clean: Clean): unknown {
	if (typeof value === "string") return clean(value);
	if (typeof value !== "object" || value === null || ArrayBuffer.isView(value)) return value;
	const copy = plainValue(value);
	if (typeof copy === "string") return clean(copy).includes(HIDDEN) ? clean(copy) : value;
	return typeof copy === "object" && copy !== null && cleanCopy(copy, clean) ? copy : value;
}

/** What the test has compared. Nothing is to be hidden in it when nothing secret was typed, but it may be large. */
const COMPARED: ReadonlySet<string | undefined> = new Set(["actual", "expected"]);

/** Clean every text of an error, a record or a list, also of the errors behind it */
export function cleanAll(holder: object, clean: Clean, seen = new Set<object>()): void {
	if (seen.has(holder)) return;
	seen.add(holder);
	changeAll(holder, (value, name) => {
		if (name === "cause" && value instanceof Error) cleanAll(value, clean, seen);
		else if (name === "errors" && Array.isArray(value)) cleanAll(value, clean, seen);
		// An error may repeat the log of Playwright all the same
		else if (clean.hasTexts || !COMPARED.has(name) || value instanceof Error) return cleanValue(value, clean);
		return value;
	});
}

/** @param isSecret - The values that a check has compared are not shown at all */
export function cleanError(error: unknown, clean: Clean, isSecret = false): unknown {
	if (typeof error === "string") return clean(error);
	if (!(error instanceof Error)) return error;
	const result: unknown = Reflect.get(error, "matcherResult");
	Reflect.deleteProperty(error, "log");
	if (isObject(result)) {
		for (const name of [...REPEATED, "message", ...(isSecret ? ["expected", "actual"] : [])]) {
			Reflect.deleteProperty(result, name);
		}
		if (isSecret) hideValues(error);
	}
	cleanAll(error, clean);
	return error;
}

function hideValues(error: Error): void {
	const frames = (error.stack ?? "")
		.replace(error.message, "")
		.split("\n")
		.filter((line) => /^\s*at /.test(line));
	const lines = stripVTControlCharacters(error.message)
		.split("\n")
		.filter((line) => PLAIN_LINE.test(line));
	error.message = [...lines, `Expected: ${HIDDEN}`, `Received: ${HIDDEN}`].join("\n");
	error.stack = [`${error.name}: ${error.message}`, ...frames].join("\n");
}

const NAMES = { chromium: "Chromium", firefox: "Firefox", webkit: "WebKit" };

/** ERR_COMPONENT_START. Playwright's own text for a missing browser is a box without the name of the component. */
export function startError(
	cause: unknown,
	{ browser = "chromium", launch }: BrowserOptions,
	place: ErrorDetails
): Error {
	const text = stripVTControlCharacters(cause instanceof Error ? cause.message : String(cause));
	const reason = driverText(new Error(text));
	if (!/Executable doesn't exist|is not found at/.test(text)) {
		return createError("ERR_COMPONENT_START", { ...place, reason }, { cause });
	}
	const { channel } = launch ?? {};
	const other = browser === "chromium" && !channel && '\n  or use the installed Chrome: launch: { channel: "chrome" }';
	const details = {
		reason: channel ? `the browser "${channel}" is not installed` : `${NAMES[browser]} is not installed`,
		hint: `npx playwright install ${channel ?? browser}${other || ""}`,
	};
	// The rest of its text is a box that says the same
	return createError("ERR_COMPONENT_START", { ...place, ...details }, { cause: new Error(reason) });
}
