/**
 * Checks of options and arguments. They look at type and range only.
 */

import { createPrivateKey, X509Certificate } from "node:crypto";
import { isIP } from "node:net";
import type { TlsConfig } from "../protocols/base/base.types";
import { createError } from "./create-error";
import { describeValue } from "./shorten";
import type { UsageError } from "./testurio-error";

/** The longest time of a timer in JavaScript */
export const MAX_DURATION = 2 ** 31 - 1;
export const DURATION = `a number of milliseconds from 0 to ${MAX_DURATION}`;

/** Throws when `value`, given as the option `path` of `owner`, is wrong. undefined has passed as "not given" before. */
export type OptionCheck = (owner: string, path: string, value: unknown) => void;

export interface OptionRule {
	check: OptionCheck;
	required: boolean;
}

export type OptionRules = Record<string, OptionCheck | OptionRule>;

export function required(check: OptionCheck): OptionRule {
	return { check, required: true };
}

export function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function invalidOption(
	owner: string,
	path: string,
	expected: string,
	value: unknown,
	hint?: string
): UsageError {
	return createError("ERR_INVALID_OPTION", { owner, path, expected, received: describeValue(value), hint });
}

/**
 * Check an options object of the user. A key without a rule is an error.
 *
 * @param path - Where the object is, when it belongs to a larger one: `messages[1]`
 */
export function checkOptions(owner: string, value: unknown, rules: OptionRules, path?: string): void {
	if (!isObject(value)) throw invalidOption(owner, path ?? "options", "an object", value);
	const pathOf = (name: string) => (path === undefined ? name : `${path}.${name}`);
	const known = Object.keys(rules);
	for (const name of Object.keys(value)) {
		if (!Object.hasOwn(rules, name))
			throw invalidOption(owner, pathOf(name), `one of ${known.join(", ")}`, "an unknown option");
	}
	for (const name of known) {
		const rule = rules[name];
		const { check, required } = typeof rule === "function" ? { check: rule, required: false } : rule;
		if (required || value[name] !== undefined) check(owner, pathOf(name), value[name]);
	}
}

/** Whether two names have the same letters but for two: a letter swapped, missing, wrong or too many */
export function isSimilar(a: string, b: string): boolean {
	const rest = [...b.toLowerCase()];
	let missing = 0;
	for (const letter of a.toLowerCase()) {
		const index = rest.indexOf(letter);
		if (index < 0) missing++;
		else rest.splice(index, 1);
	}
	return missing + rest.length <= 2;
}

export function isDuration(value: unknown): value is number {
	return typeof value === "number" && value >= 0 && value <= MAX_DURATION;
}

export function checkDuration(owner: string, path: string, value: unknown): void {
	if (!isDuration(value)) throw invalidOption(owner, path, DURATION, value);
}

/** A check for whole numbers from 0 to `max`. `unit` is what they count, for example `milliseconds`. */
export function wholeNumber(max: number, unit?: string): OptionCheck {
	const expected = `a whole number${unit ? ` of ${unit}` : ""} from 0 to ${max}`;
	return (owner, path, value) => {
		if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max) return;
		throw invalidOption(owner, path, expected, value);
	};
}

export function checkBoolean(owner: string, path: string, value: unknown): void {
	if (typeof value !== "boolean") throw invalidOption(owner, path, "true or false", value);
}

export function checkPort(owner: string, path: string, value: unknown): void {
	if (Number.isInteger(value) && Number(value) >= 0 && Number(value) <= 65535) return;
	throw invalidOption(owner, path, "a whole number from 0 to 65535", value);
}

export function checkFunction(owner: string, path: string, value: unknown): void {
	if (typeof value !== "function") throw invalidOption(owner, path, "a function", value);
}

export function checkAddress(owner: string, path: string, value: unknown): void {
	if (!isObject(value)) throw invalidOption(owner, path, "an address { host, port }", value);
	const { host } = value;
	const isName = typeof host === "string" && host !== "" && !/[\s/:]/.test(host);
	if (typeof host !== "string" || !(isName || isIP(host))) {
		const hint = typeof host === "string" && host ? 'write { host: "localhost", port: 3000 }.' : undefined;
		throw invalidOption(owner, `${path}.host`, "a host name or IP address without protocol and port", host, hint);
	}
	checkPort(owner, `${path}.port`, value.port);
}

/** Codecs of the user: name, wireFormat, encode() and decode() */
export function checkCodec(owner: string, path: string, value: unknown): void {
	if (!isObject(value)) throw invalidOption(owner, path, "a codec object", value);
	if (typeof value.name !== "string") throw invalidOption(owner, `${path}.name`, "a text", value.name);
	if (value.wireFormat !== "text" && value.wireFormat !== "binary") {
		throw invalidOption(owner, `${path}.wireFormat`, '"text" or "binary"', value.wireFormat);
	}
	checkFunction(owner, `${path}.encode`, value.encode);
	checkFunction(owner, `${path}.decode`, value.decode);
}

// ─── Schemas ───

/** sync: operation -> { request, response }; async: { clientMessages, serverMessages }; topics: topic -> schema */
export type SchemaKind = "sync" | "async" | "topics";

export const checkTopicSchemas: OptionCheck = (owner, path, value) => checkSchemaMap(owner, path, value, "topics");

export function checkSchemaMap(owner: string, path: string, value: unknown, kind: SchemaKind): void {
	if (value === undefined) return;
	const entries = schemaEntries(owner, path, value);
	if (kind === "topics") {
		for (const [name, schema] of entries) checkSchema(owner, `${path}.${name}`, schema);
		return;
	}
	for (const [name, group] of entries) {
		if (group === undefined) continue;
		for (const [part, schema] of schemaEntries(owner, `${path}.${name}`, group)) {
			if (schema !== undefined) checkSchema(owner, `${path}.${name}.${part}`, schema);
		}
	}
}

export function isSchema(value: unknown): boolean {
	return typeof value === "object" && value !== null && "parse" in value && typeof value.parse === "function";
}

function invalidSchema(owner: string, path: string, received: string): UsageError {
	return createError("ERR_INVALID_SCHEMA", { owner, path, received });
}

function checkSchema(owner: string, path: string, value: unknown): void {
	if (!isSchema(value)) throw invalidSchema(owner, path, describeValue(value));
}

function schemaEntries(owner: string, path: string, value: unknown): Array<[string, unknown]> {
	if (isSchema(value)) throw invalidSchema(owner, path, "a schema where an object of schemas is expected");
	if (!isObject(value)) throw invalidSchema(owner, path, describeValue(value));
	return Object.entries(value);
}

// ─── TLS ───

const TLS_FIELDS = ["enabled", "ca", "cert", "key", "insecureSkipVerify", "serverName"];
const CERTIFICATE = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;

export interface TlsCheckOptions {
	/** A server needs a certificate and its key */
	server?: boolean;
	component?: string;
	componentType?: string;
}

/**
 * Check a TLS configuration and return it with `enabled` set. undefined when TLS is off:
 * without a configuration, or with `enabled: false`. The content of a field is never shown.
 */
export function checkTls(tls: unknown, options: TlsCheckOptions = {}): TlsConfig | undefined {
	const { server, ...place } = options;
	const invalid = (field: string, reason: string) => createError("ERR_INVALID_TLS", { ...place, field, reason });
	/** The text of a field with PEM blocks, or undefined when it is not given */
	const pemText = (field: "ca" | "cert" | "key"): string | undefined => {
		const value = isObject(tls) ? tls[field] : undefined;
		if (value === undefined) return undefined;
		if (typeof value !== "string") throw invalid(field, "must be PEM text, not a Buffer or another value");
		if (value.trim() === "") throw invalid(field, "is empty");
		if (value.includes("-----BEGIN ")) return value;
		const isPath = !value.includes("\n") && /[\\/]|\.(?:pem|crt|cer|key)$/i.test(value);
		throw invalid(field, isPath ? "looks like a path, not like PEM text" : "is no PEM text");
	};
	const certificates = (field: "ca" | "cert", text: string): X509Certificate[] => {
		const blocks = text.match(CERTIFICATE) ?? [];
		if (blocks.length === 0) throw invalid(field, "has no certificate");
		try {
			return blocks.map((block) => new X509Certificate(block));
		} catch {
			throw invalid(field, "cannot be read as a certificate");
		}
	};

	if (tls === undefined) return undefined;
	if (!isObject(tls)) throw invalid("enabled", "is missing, tls must be an object");
	if (tls.enabled === false) return undefined;
	for (const field of Object.keys(tls)) {
		if (!TLS_FIELDS.includes(field)) throw invalid(field, `is unknown, known are ${TLS_FIELDS.join(", ")}`);
	}
	for (const field of ["enabled", "insecureSkipVerify"]) {
		if (tls[field] !== undefined && typeof tls[field] !== "boolean") throw invalid(field, "must be true or false");
	}
	const { insecureSkipVerify, serverName } = tls;
	if (serverName !== undefined && typeof serverName !== "string") throw invalid("serverName", "must be a text");

	const [ca, cert, key] = [pemText("ca"), pemText("cert"), pemText("key")];
	if (ca) {
		const authorities = certificates("ca", ca);
		// A bundle often holds an old one next to its successor
		if (authorities.every(({ validToDate }) => validToDate.getTime() < Date.now())) {
			throw invalid("ca", `expired on ${authorities[0].validToDate.toISOString().slice(0, 10)}`);
		}
	}
	if (!cert && (key || server))
		throw invalid("cert", server ? "is missing, a server needs one" : "is missing for tls.key");
	if (cert && !key) throw invalid("key", "is missing for tls.cert");
	if (cert && key) checkKeyPair(certificates("cert", cert)[0], key, invalid);

	return {
		enabled: true,
		...(ca && { ca }),
		...(cert && { cert }),
		...(key && { key }),
		...(insecureSkipVerify === true && { insecureSkipVerify }),
		...(serverName && { serverName }),
	};
}

function checkKeyPair(
	cert: X509Certificate,
	key: string,
	invalid: (field: string, reason: string) => UsageError
): void {
	let isPair: boolean;
	try {
		isPair = cert.checkPrivateKey(createPrivateKey(key));
	} catch {
		throw invalid("key", "cannot be read as a private key without passphrase");
	}
	if (!isPair) throw invalid("key", "does not belong to tls.cert");
}
