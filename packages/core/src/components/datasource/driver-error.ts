/**
 * Errors of database drivers: what they say, without the secrets of the adapter.
 */

import { createError } from "../../errors/create-error";
import { isSecretField, redactText } from "../../errors/redact";
import type { TransportError } from "../../errors/testurio-error";
import type { Address } from "../../protocols/base/base.types";
import { formatAddress } from "../base/component-roles";
import { readThrown } from "../base/user-function";

/**
 * Passwords in the configuration of an adapter: fields with such a name, and those in URLs. They are
 * looked for in driver texts, longest first, because one may be part of another.
 */
export function secretsOf(config: unknown): string[] {
	const secrets = new Set<string>();
	const seen = new Set<object>();
	const visit = (holder: unknown): void => {
		if (typeof holder !== "object" || holder === null || ArrayBuffer.isView(holder) || seen.has(holder)) return;
		seen.add(holder);
		for (const [name, value] of Object.entries(holder)) {
			if (typeof value !== "string") visit(value);
			else if (isSecretField(holder, name)) secrets.add(value);
			else for (const secret of secretsOfUrl(value)) secrets.add(secret);
		}
	};
	visit(config);
	secrets.delete("");
	return [...secrets].sort((a, b) => b.length - a.length);
}

function secretsOfUrl(text: string): string[] {
	const [, rest] = /^[a-z][a-z\d+.-]*:\/\/(.*)$/is.exec(text) ?? [];
	if (rest === undefined) return [];
	const passwords = [
		// A password with a raw @ or / is wrong, but it is still a password
		/^[^:@]*:([^@]*)@/.exec(rest)?.[1],
		/^[^:@]*:([^/?]*)@/.exec(rest)?.[1],
	];
	for (const [, name, value] of rest.matchAll(/[?&]([^=&#]+)=([^&#]*)/g)) {
		if (isSecretField({}, name)) passwords.push(value);
	}
	return passwords.filter((password) => password !== undefined).flatMap((password) => [password, decode(password)]);
}

function decode(text: string): string {
	try {
		return decodeURIComponent(text);
	} catch {
		return text;
	}
}

/**
 * Take secrets out of the texts of a thrown value and of its causes. An error stays the same object,
 * so that its class, code and fields can still be read, unless it is frozen.
 */
export function hideSecrets(reason: unknown, secrets: readonly string[]): unknown {
	if (secrets.length === 0) return reason;
	const holds = (text: unknown) => typeof text === "string" && secrets.some((secret) => text.includes(secret));
	const seen = new Set<unknown>();
	const clean = (value: unknown): unknown => {
		if (typeof value === "string" && holds(value)) return redactText(value, secrets);
		if (!(value instanceof Error) || seen.has(value)) return value;
		seen.add(value);
		try {
			// Also fields like the `input` of an invalid URL
			for (const name of new Set(["message", "stack", "cause", ...Object.keys(value)])) {
				const old: unknown = Reflect.get(value, name);
				const text = clean(old);
				if (text !== old) Object.defineProperty(value, name, { value: text, configurable: true, writable: true });
			}
			if (value instanceof AggregateError) value.errors.splice(0, Infinity, ...value.errors.map(clean));
			return value;
		} catch {
			const { text, name } = readThrown(value);
			return holds(text) ? new Error(`${name}: ${redactText(text, secrets)}`) : value;
		}
	};
	return clean(reason);
}

export interface FailedConnection {
	/** A text where the driver knows it only as a text */
	address: Address | string | undefined;
	cause: unknown;
	/** Options of the adapter, for the secrets in them */
	config: unknown;
	/** Better than the text of the cause */
	reason?: string;
}

/** ERR_COMPONENT_START of an adapter. Its DataSource adds the component. */
export function connectionError({ address, cause, config, reason }: FailedConnection): TransportError {
	const known = hideSecrets(cause, secretsOf(config));
	return createError(
		"ERR_COMPONENT_START",
		{
			address: typeof address === "string" ? address : formatAddress(address),
			reason: reason ?? driverText(known),
		},
		{ cause: known }
	);
}

/** The first line says what is wrong. Node leaves the message empty when a host has more than one address. */
export function driverText(cause: unknown): string {
	if (cause instanceof AggregateError && !cause.message) return cause.errors.map(driverText).join("; ");
	return readThrown(cause).text.split("\n")[0];
}
