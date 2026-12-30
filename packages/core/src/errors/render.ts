/**
 * Fills the templates of the catalogue.
 */

import { type CatalogueCode, type CatalogueWarning, ERRORS, type ErrorCode, WARNINGS } from "./catalogue";
import { isSecretField, redactText } from "./redact";
import { describeValue, shorten, shortList } from "./shorten";

export type ErrorDetails = Record<string, unknown>;

/** Leaves room for the line with the place: a whole message stays below 4 kB */
const MAX_MESSAGE_LENGTH = 3700;
/** A field may hold more than one value, for example the issues of a schema */
const MAX_FIELD_LENGTH = 2500;

/** Fields whose name in the details is not the one in the template */
const ALIASES: Record<string, string> = { elapsed: "elapsedMs", actual: "data" };

/**
 * A field with what makes no sense without it: quotes around it, a preposition and the space before it.
 * `{name|text}` has a text for the case that it is empty.
 */
const FIELD = /( (?:on|to|from|for|in|of))?( ?)("?)\{(\w+)(?:\|([^}]*))?\}\3/g;

function fieldText(details: ErrorDetails, name: string): string {
	if (name === "componentRef") return componentRef(details);
	const value = details[name] ?? details[ALIASES[name] ?? ""];
	if (value === undefined || value === null) return "";
	if (Array.isArray(value))
		return shortList(value.map((item) => (typeof item === "string" ? item : describeValue(item))));
	return typeof value === "string" ? shorten(value, MAX_FIELD_LENGTH) : describeValue(value);
}

/** Client "api" */
function componentRef({ componentType, component }: ErrorDetails): string {
	return [componentType, component && `"${component}"`].filter(Boolean).join(" ");
}

function renderLine(line: string, details: ErrorDetails): { text: string; isEmpty: boolean } {
	let fields = 0;
	let filled = 0;
	const text = line
		.replaceAll('{componentType} "{component}"', "{componentRef}")
		.replace(FIELD, (_, preposition: string | undefined, space: string, quote: string, name: string, other = "") => {
			fields++;
			const value = fieldText(details, name) || other;
			if (value) filled++;
			return value && `${preposition ?? ""}${space}${quote}${value}${quote}`;
		});
	return { text, isEmpty: fields > 0 && filled === 0 };
}

/** A template of the catalogue or of another package, filled with `details` */
export function renderText([first, ...rest]: readonly string[], details: ErrorDetails): string {
	const others = rest.map((line) => renderLine(line, details)).filter((line) => !line.isEmpty);
	const lines = [renderLine(first, details).text.replace(/^[:\s]+/, ""), ...others.map((line) => line.text)];
	const text = lines
		// What an empty field at the end leaves: "failed: ." and "threw x ()", and the full stop of a reason
		.map((line) => line.replace(/ \(\)/g, "").replace(/\s*:\s*(\.?)$/, "$1"))
		.map((line) => line.replace(/(?<!\.)([.!?])\.(?=\s|$)/g, "$1"))
		.join("\n");
	return shorten(redactText(text.trimEnd()), MAX_MESSAGE_LENGTH);
}

function isInCatalogue(code: ErrorCode): code is CatalogueCode {
	return Object.hasOwn(ERRORS, code);
}

/** Empty for a code whose text is in another package */
export function renderError(code: ErrorCode, details: ErrorDetails): string {
	return isInCatalogue(code) ? renderText(ERRORS[code].text, details) : "";
}

export function renderWarning(code: CatalogueWarning, details: ErrorDetails): string {
	return renderText(WARNINGS[code].text, details);
}

/**
 * Details as they are kept on an error: texts, numbers, booleans and lists of them, without secrets.
 * Every other value becomes a short text, so that details can always be serialised.
 */
export function plainDetails(details: ErrorDetails): ErrorDetails {
	const plain: ErrorDetails = {};
	for (const [name, value] of Object.entries(details)) {
		if (value === undefined) continue;
		if (isSecretField(details, name)) plain[name] = "***";
		else plain[name] = Array.isArray(value) ? value.map(plainValue) : plainValue(value);
	}
	return plain;
}

function plainValue(value: unknown): unknown {
	if (typeof value === "string") return redactText(shorten(value, MAX_FIELD_LENGTH));
	if (typeof value === "boolean" || value === null || Number.isFinite(value)) return value;
	return describeValue(value);
}
