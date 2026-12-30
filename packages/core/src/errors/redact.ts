/**
 * Removes secrets from texts and values before anybody sees them.
 */

import { types } from "node:util";
import { isDeepEqual } from "../components/base/expect/deep-equal";
import { bytesOf, isWebBody, type WebBody } from "../web-values";

const HIDDEN = "***";
/** In the place of a secret that is not the expected one */
const HIDDEN_OTHER = "*** (other value)";
/** Stands for it in a text while the other patterns read that: like HIDDEN, no pattern ends inside of it */
const OTHER_PLACE = `${HIDDEN}\uE000`;
/** Names that modules have added, for all copies of testurio in the process */
const ADDED = Symbol.for("testurio.secretNames");
const given: unknown = Reflect.get(globalThis, ADDED);
const added: Set<string> = given instanceof Set ? given : new Set();
Reflect.set(globalThis, ADDED, added);
export function addSecretNames(names: readonly string[] = []): void {
	for (const name of names) added.add(name.replace(/[^\w-]/g, "\\$&"));
}
let builtFor = -1;
let SECRET_NAME: RegExp;
let QUOTED: RegExp;
let PLAIN: RegExp;
let SECRET_FORM_NAME: RegExp;
let MAY_HAVE_SECRET: RegExp;
function patterns(): void {
	if (builtFor === added.size) return;
	builtFor = added.size;
	const more = [...added].map((name) => `|${name}`).join("");
	const SECRET_WORD = `[\\w-]*(?:password|passwd|passphrase|secret|token|api[-_]?key|private[-_]?key)|(?:proxy-)?authorization|(?:set-)?cookie${more}`;
	SECRET_NAME = new RegExp(
		`^(?:.*(?:password|passwd|passphrase|secret|token|api[-_]?key)|(?:proxy-)?authorization|(?:set-)?cookie|private[-_]?key${more})$`,
		"i"
	);
	QUOTED = new RegExp(
		`(?<![\\w-])((?:\\\\?["'])?(?:${SECRET_WORD})(?:\\\\?["'])?\\s*[:=]\\s*)(\\\\?["'])([\\s\\S]*?)(?:\\2|$)`,
		"gi"
	);
	PLAIN = new RegExp(`((?:^|[^\\w-])(?:${SECRET_WORD})\\s*[=:]\\s*)(?!\\\\?["']|\\*{3})([^\\s&,;"'}\\])]+)`, "gi");
	SECRET_FORM_NAME = new RegExp(`\\bname="(?:${SECRET_WORD})"`, "i");
	MAY_HAVE_SECRET = new RegExp(
		`(?:pass(?:word|wd|phrase)|secret|token|key|authorization|cookie${more})(?:\\\\?["'])?\\s*[:=]|PRIVATE KEY|form-data;|[a-z\\d+.-]:\\/\\/[^ \\r\\n/:?#"']*:[^ \\r\\n/?#"']*@`,
		"i"
	);
}

const PEM_KEY = /-----BEGIN ([A-Z ]*)PRIVATE KEY-----[\s\S]*?(?:-----END \1PRIVATE KEY-----|$)/g;
const URL_PASSWORD = /(?<![a-z\d+.-])([a-z][a-z\d+.-]*:\/\/[^\s:/?#@"']*):([^\s/?#"']*)@/gi;
const HEADER = /\b((?:proxy-)?authorization|(?:set-)?cookie)(\s*:\s*)(?!["'\\*])([^\r\n"']+)/gi;
/** The headers of a field of a multipart body, and the empty line before its value. Without that line it matches too. */
const FORM_HEADERS = /form-data;[^\r\n]*(?:\r\n[^\r\n]+)*(\r\n\r\n)?/gi;

/**
 * Every pattern above needs one of these. Most texts and bytes have none, and the search for one is fast in large
 * ones. A name alone is not enough: "key" and "://" are in most large random values.
 */

/** Hide secrets in a text. `known` are secrets of the component that a driver may repeat in its texts. */
export function redactText(text: string, known: readonly string[] = []): string {
	patterns();
	let result = text;
	for (const secret of known) {
		if (secret) result = result.replaceAll(secret, HIDDEN);
	}
	return hideIn(result, keepMark);
}

/** Gets a secret and the pattern that has found it, returns what stands in its place */
type Hide = (secret: string, pattern: RegExp) => string;

function hideIn(text: string, hide: Hide): string {
	patterns();
	if (!MAY_HAVE_SECRET.test(text)) return text;
	const plain = text
		.replace(PEM_KEY, (key: string) => hide(key, PEM_KEY))
		.replace(URL_PASSWORD, (_, start: string, secret: string) => `${start}:${hide(secret, URL_PASSWORD)}@`)
		.replace(
			QUOTED,
			(_, start: string, quote: string, secret: string) => `${start}${quote}${hide(secret, QUOTED)}${quote}`
		);
	return hideFormValues(plain, hide)
		.replace(HEADER, (_, name: string, colon: string, secret: string) => `${name}${colon}${hide(secret, HEADER)}`)
		.replace(PLAIN, (_, start: string, secret: string) => `${start}${hide(secret, PLAIN)}`);
}

/** The value of a secret field of a multipart body ends at the next boundary */
function hideFormValues(text: string, hide: Hide): string {
	const headers = new RegExp(FORM_HEADERS);
	let result = "";
	let end = 0;
	for (let match = headers.exec(text); match; match = headers.exec(text)) {
		const [block, emptyLine] = match;
		if (!emptyLine || !SECRET_FORM_NAME.test(block)) continue;
		const start = headers.lastIndex;
		const boundary = text.indexOf("\r\n--", start);
		result += text.slice(end, start);
		end = boundary < 0 ? text.length : boundary;
		result += hide(text.slice(start, end), FORM_HEADERS);
		headers.lastIndex = end;
	}
	return result + text.slice(end);
}

/** A value that redactPair() has hidden already says no more than that */
function keepMark(secret: unknown): string {
	// With the space that belongs to the text around it
	return typeof secret === "string" && secret.trim() === HIDDEN_OTHER ? secret : HIDDEN;
}

/**
 * A copy of plain objects, lists, bytes, Map, Set and Error without secrets. A FormData, a Blob and the like become
 * what `printWebBody()` gives; other objects stay what they are.
 */
export function redactValue(value: unknown): unknown {
	return copy(value, { done: new Map(), toPlain: false });
}

/**
 * A copy without secrets that another process can get. An object of a class becomes what `toJSON()` gives, or a plain
 * object with its fields, and a function or a symbol becomes a text. So it looks like the original in a report.
 */
export function plainValue(value: unknown): unknown {
	return copy(value, { done: new Map(), toPlain: true });
}

/** Whether the field `name` of `holder` is a secret. `key` alone is a normal field, for example of a Kafka message. */
export function isSecretField(holder: object, name: string): boolean {
	patterns();
	return SECRET_NAME.test(name) || (name === "key" && ("cert" in holder || "ca" in holder));
}

/** Whether it still has to be hidden: an empty one, or one that says that it is another one, stays */
export function isOpenSecret(holder: object, name: string): boolean {
	if (!isSecretField(holder, name)) return false;
	try {
		return isOpen(Reflect.get(holder, name));
	} catch {
		return true;
	}
}

/** A value under the name of a secret that says something, so it is no mark */
export function isOpen(secret: unknown): boolean {
	return secret != null && keepMark(secret) !== secret;
}

/** The same for the entries of a Map */
export function isSecretKey(map: ReadonlyMap<unknown, unknown>, key: unknown): boolean {
	if (typeof key !== "string") return false;
	return isSecretField({}, key) || (key === "key" && (map.has("cert") || map.has("ca")));
}

type PlainObject = Record<string, unknown>;

interface Copies {
	/** By the original. An object that is used twice or in a cycle has one copy. */
	done: Map<object, unknown>;
	toPlain: boolean;
}

function isPlain(value: unknown): value is PlainObject {
	if (typeof value !== "object" || value === null) return false;
	const prototype: unknown = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

function copy(value: unknown, copies: Copies): unknown {
	if (typeof value === "string") return redactText(value);
	if (typeof value === "function" || typeof value === "symbol") return copies.toPlain ? nameOf(value) : value;
	if (typeof value !== "object" || value === null) return value;
	if (copies.done.has(value)) return copies.done.get(value);
	try {
		return copyObject(value, copies);
	} catch {
		// A getter or a Proxy that throws
		return "[Unreadable]";
	}
}

/** As safeStringify() writes it */
function nameOf(value: symbol | { name: string }): string {
	if (typeof value === "symbol") return String(value);
	return `[Function${value.name ? `: ${value.name}` : ""}]`;
}

function copyObject(value: object, copies: Copies): unknown {
	const { done, toPlain } = copies;
	if (Array.isArray(value)) {
		const list: unknown[] = [];
		done.set(value, list);
		for (const item of value) list.push(copy(item, copies));
		return list;
	}
	if (value instanceof Map) {
		const map = new Map<unknown, unknown>();
		done.set(value, map);
		for (const [key, item] of value) {
			const isHidden = item != null && isSecretKey(value, key);
			map.set(copy(key, copies), isHidden ? keepMark(item) : copy(item, copies));
		}
		return map;
	}
	if (value instanceof Set) {
		const set = new Set<unknown>();
		done.set(value, set);
		for (const item of value) set.add(copy(item, copies));
		return set;
	}
	if (value instanceof Error) return copyError(value, copies);
	if (value instanceof Uint8Array) {
		const bytes = redactBytes(value);
		// A Buffer that is cloned is a Buffer no more
		const result =
			!toPlain || bytes !== value ? bytes : Buffer.isBuffer(value) ? Buffer.from(value) : structuredClone(value);
		done.set(value, result);
		return result;
	}
	if (isWebBody(value) && !types.isArrayBuffer(value)) {
		const plain = copy(printWebBody(value), copies);
		done.set(value, plain);
		return plain;
	}
	if (toPlain) {
		// Before toJSON(), which dates have as well
		if (ArrayBuffer.isView(value) || isBuiltIn(value)) return structuredClone(value);
		if (hasToJson(value)) {
			done.set(value, "[Circular]");
			const plain = copy(callToJson(value), copies);
			done.set(value, plain);
			return plain;
		}
	} else if (!isPlain(value)) {
		return value;
	}

	const result: PlainObject = {};
	done.set(value, result);
	copyFields(value, result, copies);
	return result;
}

/** Of these a copy has all that they hold */
function isBuiltIn(value: object): boolean {
	return value instanceof Date || value instanceof RegExp || value instanceof ArrayBuffer;
}

interface WithToJson {
	toJSON(): unknown;
}

function hasToJson(value: object): value is WithToJson {
	return "toJSON" in value && typeof value.toJSON === "function";
}

function callToJson(value: WithToJson): unknown {
	try {
		return value.toJSON();
	} catch (error) {
		return `[toJSON() threw ${error}]`;
	}
}

function copyFields(source: object, target: object, copies: Copies): void {
	for (const name of Object.keys(source)) {
		let item: unknown;
		try {
			item = Reflect.get(source, name);
		} catch (error) {
			if (!copies.toPlain) throw error;
			item = `[Threw ${error}]`;
		}
		// JSON leaves it out as well
		if (copies.toPlain && typeof item === "symbol") continue;
		const plain = item != null && isSecretField(source, name) ? keepMark(item) : copy(item, copies);
		// Not an assignment: that of "__proto__" would change the target
		Object.defineProperty(target, name, { value: plain, enumerable: true, writable: true, configurable: true });
	}
}

/** An Error of the same class, unless it has to be plain */
function copyError(error: Error, copies: Copies): Error {
	const result = new Error(redactText(String(error.message)));
	copies.done.set(error, result);
	const hidden = { enumerable: false, writable: true, configurable: true };
	if (!copies.toPlain) Object.setPrototypeOf(result, Object.getPrototypeOf(error));
	// Another process learns the class by this name only
	if (result.name !== error.name) Object.defineProperty(result, "name", { ...hidden, value: String(error.name) });
	const stack = typeof error.stack === "string" ? redactText(error.stack) : undefined;
	Object.defineProperty(result, "stack", { ...hidden, value: stack });
	for (const name of ["cause", "errors"]) {
		if (!Object.hasOwn(error, name)) continue;
		Object.defineProperty(result, name, { ...hidden, value: copy(Reflect.get(error, name), copies) });
	}
	copyFields(error, result, copies);
	return result;
}

// ─── Two values that are compared ───

export interface ValuePair {
	expected: unknown;
	actual: unknown;
}

/**
 * Both values as from redactValue(). A secret of `actual` that is not the one in the same place of `expected`
 * becomes `*** (other value)`, so that a diff shows where they differ. Bytes become what safeStringify() prints.
 */
export function redactPair(expected: unknown, actual: unknown): ValuePair {
	return copyPair(expected, actual, newPairCopies());
}

/** The same for the field `name` of both, which may be objects of a class */
export function redactFieldPair(expected: object, actual: object, name: string): ValuePair {
	const [value, other]: [unknown, unknown] = [Reflect.get(expected, name), Reflect.get(actual, name)];
	const isHidden = value != null && isSecretField(expected, name);
	const isOtherHidden = other != null && isSecretField(actual, name);
	return copyField({ value, isHidden }, { value: other, isHidden: isOtherHidden }, newPairCopies());
}

function newPairCopies(): PairCopies {
	return {
		pairs: new Map(),
		expected: { done: new Map(), toPlain: false },
		actual: { done: new Map(), toPlain: false },
	};
}

interface PairCopies {
	/** By the expected and then by the actual object */
	pairs: Map<object, Map<object, ValuePair>>;
	/** Of objects without a counterpart */
	expected: Copies;
	actual: Copies;
}

function copyPair(expected: unknown, actual: unknown, copies: PairCopies): ValuePair {
	if (typeof expected === "string" && typeof actual === "string") return redactTexts(expected, actual);
	try {
		if (Array.isArray(expected) && Array.isArray(actual)) return copyLists(expected, actual, copies);
		if (isPlain(expected) && isPlain(actual)) return copyObjects(expected, actual, copies);
		if (expected instanceof Map && actual instanceof Map) return copyMaps(expected, actual, copies);
		if (expected instanceof Uint8Array && actual instanceof Uint8Array) return printBytePair(expected, actual);
	} catch {
		// One of them cannot be read
	}
	return { expected: copy(expected, copies.expected), actual: copy(actual, copies.actual) };
}

function copyLists(expected: unknown[], actual: unknown[], copies: PairCopies): ValuePair {
	const known = copies.pairs.get(expected)?.get(actual);
	if (known) return known;
	const [first, second]: [unknown[], unknown[]] = [[], []];
	notePair(copies, expected, actual, { expected: first, actual: second });
	for (let index = 0; index < Math.max(expected.length, actual.length); index++) {
		const pair = copyPair(expected[index], actual[index], copies);
		if (index < expected.length) first.push(pair.expected);
		if (index < actual.length) second.push(pair.actual);
	}
	return { expected: first, actual: second };
}

function copyObjects(expected: PlainObject, actual: PlainObject, copies: PairCopies): ValuePair {
	const known = copies.pairs.get(expected)?.get(actual);
	if (known) return known;
	const [first, second]: [PlainObject, PlainObject] = [{}, {}];
	const result = { expected: first, actual: second };
	notePair(copies, expected, actual, result);
	const entries = copyEntries(new Map(Object.entries(expected)), new Map(Object.entries(actual)), copies);
	Object.assign(first, Object.fromEntries(entries.expected));
	Object.assign(second, Object.fromEntries(entries.actual));
	return result;
}

function copyMaps(expected: Entries, actual: Entries, copies: PairCopies): ValuePair {
	const known = copies.pairs.get(expected)?.get(actual);
	if (known) return known;
	const [first, second] = [new Map<unknown, unknown>(), new Map<unknown, unknown>()];
	const result = { expected: first, actual: second };
	notePair(copies, expected, actual, result);
	const entries = copyEntries(expected, actual, copies);
	for (const [key, value] of entries.expected) first.set(copy(key, copies.expected), value);
	for (const [key, value] of entries.actual) second.set(copy(key, copies.actual), value);
	return result;
}

type Entries = ReadonlyMap<unknown, unknown>;

/** With the keys as they are */
function copyEntries(expected: Entries, actual: Entries, copies: PairCopies): { expected: Entries; actual: Entries } {
	const [first, second] = [new Map<unknown, unknown>(), new Map<unknown, unknown>()];
	for (const [name, value] of expected) {
		const other = actual.get(name);
		const isHidden = value != null && isSecretKey(expected, name);
		const isOtherHidden = other != null && isSecretKey(actual, name);
		const pair = copyField({ value, isHidden }, { value: other, isHidden: isOtherHidden }, copies);
		first.set(name, pair.expected);
		if (actual.has(name)) second.set(name, pair.actual);
	}
	for (const [name, value] of actual) {
		if (expected.has(name)) continue;
		second.set(name, value != null && isSecretKey(actual, name) ? HIDDEN : copy(value, copies.actual));
	}
	return { expected: first, actual: second };
}

interface Field {
	value: unknown;
	isHidden: boolean;
}

function copyField(expected: Field, actual: Field, copies: PairCopies): ValuePair {
	if (expected.isHidden && actual.isHidden) {
		const isSame = isDeepEqual(expected.value, actual.value, { strict: true });
		return { expected: HIDDEN, actual: isSame ? HIDDEN : HIDDEN_OTHER };
	}
	const pair = copyPair(expected.value, actual.value, copies);
	return {
		expected: expected.isHidden ? HIDDEN : pair.expected,
		actual: actual.isHidden ? HIDDEN : pair.actual,
	};
}

function notePair({ pairs }: PairCopies, expected: object, actual: object, pair: ValuePair): void {
	const known = pairs.get(expected) ?? new Map<object, ValuePair>();
	pairs.set(expected, known.set(actual, pair));
}

function redactTexts(expected: string, actual: string): ValuePair {
	const pair = hidePair(
		expected,
		actual,
		() => HIDDEN,
		() => OTHER_PLACE
	);
	return { expected: pair.expected, actual: pair.actual.replaceAll(OTHER_PLACE, HIDDEN_OTHER) };
}

/** Compares the secrets that the same pattern finds, one after another */
function hidePair(
	expected: string,
	actual: string,
	hidden: (secret: string) => string,
	other: (secret: string) => string
): { expected: string; actual: string } {
	const found = new Map<RegExp, { secrets: string[]; compared: number }>();
	const first = hideIn(expected, (secret, pattern) => {
		const entry = found.get(pattern) ?? { secrets: [], compared: 0 };
		found.set(pattern, entry);
		entry.secrets.push(secret);
		return hidden(secret);
	});
	const second = hideIn(actual, (secret, pattern) => {
		const entry = found.get(pattern);
		const known = entry?.secrets[entry.compared++];
		return known === undefined || known === secret ? hidden(secret) : other(secret);
	});
	return { expected: first, actual: second };
}

// ─── Bytes ───

/** Bytes whose hex is printed */
const MAX_HEX_BYTES = 100;
/** Bytes that are read for it. A secret that is longer is hidden too, only the password of a URL has to end here. */
const HEX_WINDOW = 8192;
/**
 * Each stands for one byte of a secret in a text of bytes, which has one character for each byte. No byte gives such a
 * character, and written back as latin1 it is "*".
 */
const HIDDEN_BYTE = "\uE02A";
const OTHER_BYTE = "\uE12A";
/** Part of a letter in UTF-8, but a space for the patterns: there a secret would end. Written back it is \xA0 again. */
const BYTE_A0 = "\uE0A0";
const PARTS = new RegExp(`${HIDDEN_BYTE}+|${OTHER_BYTE}+|[^${HIDDEN_BYTE}${OTHER_BYTE}]+`, "g");

/** The same bytes, or a copy with `*` in the place of each byte of a secret */
function redactBytes(bytes: Uint8Array): Uint8Array {
	const text = textOfBytes(bytes);
	const hidden = hideIn(text, hideBytes);
	if (hidden === text) return bytes;
	const result = Buffer.from(hidden, "latin1");
	return Buffer.isBuffer(bytes) ? result : new Uint8Array(result);
}

interface PrintedBytes {
	__type: string;
	length: number;
	/** Of two different values, where the second one differs from the first one */
	difference?: string;
	/** Of the first bytes, with `***` in the place of a secret */
	hex: string;
}

/** Bytes as messages and reports show them */
export function printBytes(bytes: Uint8Array): PrintedBytes {
	return { __type: bytes.constructor.name, length: bytes.length, hex: hexOf(bytes) };
}

/** A body of the web platform as messages and reports show it. A Blob or a stream is not read for that. */
export function printWebBody(body: WebBody): object {
	if (types.isArrayBuffer(body)) return { ...printBytes(new Uint8Array(body)), __type: "ArrayBuffer" };
	if (types.isDataView(body)) return { ...printBytes(bytesOf(body)), __type: "DataView" };
	if (body instanceof FormData || body instanceof URLSearchParams) {
		const fields: [string, unknown][] = [...body.entries()];
		const entries = fields.map(([name, value]) => [name, isSecretField({}, name) ? HIDDEN : value]);
		return { __type: body instanceof FormData ? "FormData" : "URLSearchParams", entries };
	}
	if (!(body instanceof Blob)) return { __type: "ReadableStream" };
	const { type, size } = body;
	return body instanceof File ? { __type: "File", name: body.name, type, size } : { __type: "Blob", type, size };
}

/** Hex of the first `limit` bytes without secrets */
export function hexOf(bytes: Uint8Array, limit = MAX_HEX_BYTES): string {
	return hexOfText(hideIn(textOfBytes(bytes.subarray(0, HEX_WINDOW)), hideBytes), limit);
}

/** The rest of the bytes may differ as well, so both are read as a whole */
function printBytePair(expected: Uint8Array, actual: Uint8Array): ValuePair {
	const texts = hidePair(textOfBytes(expected), textOfBytes(actual), hideBytes, (secret) =>
		OTHER_BYTE.repeat(secret.length)
	);
	const difference = Buffer.compare(expected, actual) === 0 ? undefined : differenceOf(texts.expected, texts.actual);
	return {
		expected: { ...printBytes(expected), hex: hexOfText(texts.expected) },
		actual: {
			__type: actual.constructor.name,
			length: actual.length,
			...(difference && { difference }),
			hex: hexOfText(texts.actual),
		},
	};
}

function differenceOf(expected: string, actual: string): string {
	if (expected === actual) return HIDDEN_OTHER;
	let index = 0;
	while (index < actual.length && expected[index] === actual[index]) index++;
	return `${actual[index] === OTHER_BYTE ? `${HIDDEN_OTHER} ` : ""}from byte ${index}`;
}

function hideBytes(secret: string): string {
	return HIDDEN_BYTE.repeat(secret.length);
}

function textOfBytes({ buffer, byteOffset, byteLength }: Uint8Array): string {
	const text = Buffer.from(buffer, byteOffset, byteLength).toString("latin1");
	patterns();
	return MAY_HAVE_SECRET.test(text) ? text.replaceAll("\xA0", BYTE_A0) : text;
}

function hexOfText(text: string, limit = MAX_HEX_BYTES): string {
	return text.slice(0, limit).replace(PARTS, (part) => {
		if (part.startsWith(HIDDEN_BYTE)) return HIDDEN;
		if (part.startsWith(OTHER_BYTE)) return HIDDEN_OTHER;
		return Buffer.from(part, "latin1").toString("hex");
	});
}
