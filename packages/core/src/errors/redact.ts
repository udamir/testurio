/**
 * Removes secrets from texts and values before anybody sees them.
 */

import { isDeepEqual } from "../components/base/expect/deep-equal";

const HIDDEN = "***";
/** In the place of a secret that is not the expected one */
const HIDDEN_OTHER = "*** (other value)";
/** Stands for it in a text while the other patterns read that: like HIDDEN, no pattern ends inside of it */
const OTHER_PLACE = `${HIDDEN}\uE000`;
const SECRET_NAME =
	/^(?:.*(?:password|passwd|passphrase|secret|token|api[-_]?key)|(?:proxy-)?authorization|(?:set-)?cookie|private[-_]?key)$/i;
const SECRET_WORD =
	"[\\w-]*(?:password|passwd|passphrase|secret|token|api[-_]?key|private[-_]?key)|(?:proxy-)?authorization|(?:set-)?cookie";

const PEM_KEY = /-----BEGIN ([A-Z ]*)PRIVATE KEY-----[\s\S]*?(?:-----END \1PRIVATE KEY-----|$)/g;
const URL_PASSWORD = /(?<![a-z\d+.-])([a-z][a-z\d+.-]*:\/\/[^\s:/?#@"']*):([^\s/?#"']*)@/gi;
/** `"password": "x"` of JSON and of printed objects; the backslash is for JSON inside of JSON */
const QUOTED = new RegExp(
	`(?<![\\w-])((?:\\\\?["'])?(?:${SECRET_WORD})(?:\\\\?["'])?\\s*[:=]\\s*)(\\\\?["'])([\\s\\S]*?)(?:\\2|$)`,
	"gi"
);
const HEADER = /\b((?:proxy-)?authorization|(?:set-)?cookie)(\s*:\s*)(?!["'\\*])([^\r\n"']+)/gi;
const PLAIN = new RegExp(`((?:^|[^\\w-])(?:${SECRET_WORD})\\s*[=:]\\s*)(?!\\\\?["']|\\*{3})([^\\s&,;"'}\\])]+)`, "gi");

/** Every pattern above needs one of these. Most texts have none, and the search for one is fast in large ones. */
const MAY_HAVE_SECRET = /pass|secret|token|key|authorization|cookie|:\/\//i;

/** Hide secrets in a text. `known` are secrets of the component that a driver may repeat in its texts. */
export function redactText(text: string, known: readonly string[] = []): string {
	let result = text;
	for (const secret of known) {
		if (secret) result = result.replaceAll(secret, HIDDEN);
	}
	return hideIn(result, keepMark);
}

/** Gets a secret and the pattern that has found it, returns what stands in its place */
type Hide = (secret: string, pattern: RegExp) => string;

function hideIn(text: string, hide: Hide): string {
	if (!MAY_HAVE_SECRET.test(text)) return text;
	return text
		.replace(PEM_KEY, (key: string) => hide(key, PEM_KEY))
		.replace(URL_PASSWORD, (_, start: string, secret: string) => `${start}:${hide(secret, URL_PASSWORD)}@`)
		.replace(
			QUOTED,
			(_, start: string, quote: string, secret: string) => `${start}${quote}${hide(secret, QUOTED)}${quote}`
		)
		.replace(HEADER, (_, name: string, colon: string, secret: string) => `${name}${colon}${hide(secret, HEADER)}`)
		.replace(PLAIN, (_, start: string, secret: string) => `${start}${hide(secret, PLAIN)}`);
}

/** A value that redactPair() has hidden already says no more than that */
function keepMark(secret: unknown): string {
	// With the space that belongs to the text around it
	return typeof secret === "string" && secret.trim() === HIDDEN_OTHER ? secret : HIDDEN;
}

/** A copy of plain objects, lists, Map, Set and Error without secrets; other objects stay what they are */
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
	return SECRET_NAME.test(name) || (name === "key" && ("cert" in holder || "ca" in holder));
}

/** Whether it still has to be hidden: an empty one, or one that says that it is another one, stays */
export function isOpenSecret(holder: object, name: string): boolean {
	if (!isSecretField(holder, name)) return false;
	try {
		const secret: unknown = Reflect.get(holder, name);
		return secret != null && keepMark(secret) !== secret;
	} catch {
		return true;
	}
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
	if (toPlain) {
		// Before toJSON(), which bytes and dates have as well
		if (Buffer.isBuffer(value)) return Buffer.from(value);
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
 * becomes `*** (other value)`, so that a diff shows where they differ.
 */
export function redactPair(expected: unknown, actual: unknown): ValuePair {
	const [first, second]: [Copies, Copies] = [
		{ done: new Map(), toPlain: false },
		{ done: new Map(), toPlain: false },
	];
	return copyPair(expected, actual, { pairs: new Map(), expected: first, actual: second });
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
		if (isHidden && isOtherHidden) {
			first.set(name, HIDDEN);
			second.set(name, isDeepEqual(value, other, { strict: true }) ? HIDDEN : HIDDEN_OTHER);
			continue;
		}
		const pair = copyPair(value, other, copies);
		first.set(name, isHidden ? HIDDEN : pair.expected);
		if (actual.has(name)) second.set(name, isOtherHidden ? HIDDEN : pair.actual);
	}
	for (const [name, value] of actual) {
		if (expected.has(name)) continue;
		second.set(name, value != null && isSecretKey(actual, name) ? HIDDEN : copy(value, copies.actual));
	}
	return { expected: first, actual: second };
}

function notePair({ pairs }: PairCopies, expected: object, actual: object, pair: ValuePair): void {
	const known = pairs.get(expected) ?? new Map<object, ValuePair>();
	pairs.set(expected, known.set(actual, pair));
}

/** Compares the secrets that the same pattern finds, one after another */
function redactTexts(expected: string, actual: string): ValuePair {
	const found = new Map<RegExp, { secrets: string[]; compared: number }>();
	const first = hideIn(expected, (secret, pattern) => {
		const entry = found.get(pattern) ?? { secrets: [], compared: 0 };
		found.set(pattern, entry);
		entry.secrets.push(secret);
		return HIDDEN;
	});
	const second = hideIn(actual, (secret, pattern) => {
		const entry = found.get(pattern);
		const other = entry?.secrets[entry.compared++];
		return other === undefined || other === secret ? HIDDEN : OTHER_PLACE;
	});
	return { expected: first, actual: second.replaceAll(OTHER_PLACE, HIDDEN_OTHER) };
}
