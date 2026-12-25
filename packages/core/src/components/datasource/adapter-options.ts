/**
 * Checks of the options of data source adapters.
 */

import { checkOptions, invalidOption, isObject, type OptionCheck, type OptionRules } from "../../errors/checks";
import { createError } from "../../errors/create-error";

export const checkText: OptionCheck = (owner, path, value) => {
	if (typeof value !== "string") throw invalidOption(owner, path, "a text", value);
};

export const checkHost: OptionCheck = (owner, path, value) => {
	if (typeof value === "string" && value.trim() && !value.includes("://")) return;
	throw invalidOption(owner, path, "a host name or IP address without protocol", value);
};

export const checkCount: OptionCheck = (owner, path, value) => {
	if (Number.isSafeInteger(value) && Number(value) >= 0) return;
	throw invalidOption(owner, path, "a whole number from 0", value);
};

export const checkObject: OptionCheck = (owner, path, value) => {
	if (!isObject(value)) throw invalidOption(owner, path, "an object", value);
};

export interface UrlOption {
	/** Name of the option with the whole address, for example connectionString */
	name: string;
	pattern: RegExp;
	example: string;
	/** Other options that say where or what to connect to. One of them is enough, the rest has defaults. */
	alternatives: readonly string[];
}

/**
 * Check the options of an adapter that takes its address as one text or as host and port. Fields of
 * `options`, which go to the driver as they are, count as well.
 */
export function checkAdapterOptions(owner: string, config: unknown, rules: OptionRules, url: UrlOption): void {
	checkOptions(owner, config ?? {}, { ...rules, options: checkObject });
	const { options, ...own } = isObject(config) ? config : {};
	const given: Record<string, unknown> = { ...(isObject(options) && options) };
	for (const [name, value] of Object.entries(own)) given[name] ??= value;

	const text = given[url.name];
	if (text === undefined) {
		if (url.alternatives.some((name) => given[name] !== undefined)) return;
		throw invalidOption(owner, url.name, "a URL, or host and port instead of it", text, `write ${url.example}.`);
	}
	if (typeof text !== "string" || !url.pattern.test(text)) {
		// The text may hold a password that cannot be found in it
		throw createError("ERR_INVALID_OPTION", {
			owner,
			path: url.name,
			expected: `a URL like ${url.example}`,
			received: typeof text === "string" ? "a text without its protocol" : `a value of the type ${typeof text}`,
		});
	}
	for (const name of ["host", "port"]) {
		if (given[name] === undefined) continue;
		throw invalidOption(
			owner,
			name,
			`nothing, because ${url.name} has the address`,
			given[name],
			`use either ${url.name} or host and port.`
		);
	}
}
