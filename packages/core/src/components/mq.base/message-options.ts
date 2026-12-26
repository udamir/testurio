/**
 * Checks of what a test gives to publish() and publishBatch(). Each adapter has its own options, so it calls them
 * itself, before it encodes: with a wrong option nothing is sent.
 */

import {
	checkOptions,
	invalidOption,
	isObject,
	type OptionCheck,
	type OptionRules,
	required,
} from "../../errors/checks";
import { isSecretField } from "../../errors/redact";

/** A check for headers, with the types that their values can have. undefined is a header that is not set. */
export function headersOf(...types: ("string" | "number" | "boolean")[]): OptionCheck {
	const names = types.map((type) => (type === "string" ? "text" : type));
	const expected = `a ${new Intl.ListFormat("en", { type: "disjunction" }).format(names)}`;
	return (owner, path, headers) => {
		if (!isObject(headers)) throw invalidOption(owner, path, "an object of headers", headers);
		for (const [name, value] of Object.entries(headers)) {
			if (value === undefined) continue;
			if (types.some((type) => typeof value === type) && (typeof value !== "number" || Number.isFinite(value)))
				continue;
			throw invalidOption(owner, `${path}.${name}`, expected, isSecretField(headers, name) ? "***" : value);
		}
	};
}

/** The headers of a message without those that are not set */
export function givenHeaders<V>(headers: Record<string, V | undefined> = {}): Record<string, V> {
	const isGiven = (entry: [string, V | undefined]): entry is [string, V] => entry[1] !== undefined;
	return Object.fromEntries(Object.entries(headers).filter(isGiven));
}

const checkPayload: OptionCheck = (owner, path, value) => {
	if (value === undefined) throw invalidOption(owner, path, "the payload of the message", value);
};

/** @param adapter - Name of its class */
export function checkPublishOptions(adapter: string, options: unknown, rules: OptionRules): void {
	if (options !== undefined) checkOptions(`publish() of ${adapter}`, options, rules);
}

/** The entries of a batch are `{ payload, ... }` with the options of publish() */
export function checkBatch(adapter: string, messages: readonly unknown[], rules: OptionRules): void {
	const entryRules = { payload: required(checkPayload), ...rules };
	for (const [index, message] of messages.entries()) {
		checkOptions(`publishBatch() of ${adapter}`, message, entryRules, `messages[${index}]`);
	}
}

/** The entries of a batch that were not sent, for the text of ERR_PUBLISH: ` (entries 1 and 3 of 4)` */
export function describeEntries(indexes: readonly number[], total: number): string {
	const numbers = new Intl.ListFormat("en").format(indexes.map((index) => String(index + 1)));
	return ` (${indexes.length === 1 ? "entry" : "entries"} ${numbers} of ${total})`;
}
