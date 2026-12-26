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

/** A copy of plain objects and arrays without secrets; other objects stay what they are */
export function redactValue(value: unknown): unknown {
	return copy(value, new Map());
}

/** Whether the field `name` of `holder` is a secret. `key` alone is a normal field, for example of a Kafka message. */
export function isSecretField(holder: object, name: string): boolean {
	return SECRET_NAME.test(name) || (name === "key" && ("cert" in holder || "ca" in holder));
}

type PlainObject = Record<string, unknown>;

function isPlain(value: unknown): value is PlainObject {
	if (typeof value !== "object" || value === null) return false;
	const prototype: unknown = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

function copy(value: unknown, copies: Map<object, unknown>): unknown {
	if (typeof value === "string") return redactText(value);
	if (typeof value !== "object" || value === null) return value;
	const known = copies.get(value);
	if (known) return known;
	try {
		return copyObject(value, copies);
	} catch {
		// A getter or a Proxy that throws
		return "[Unreadable]";
	}
}

function copyObject(value: object, copies: Map<object, unknown>): unknown {
	if (Array.isArray(value)) {
		const list: unknown[] = [];
		copies.set(value, list);
		for (const item of value) list.push(copy(item, copies));
		return list;
	}
	if (!isPlain(value)) return value;

	const result: PlainObject = {};
	copies.set(value, result);
	for (const [name, item] of Object.entries(value)) {
		result[name] = item != null && isSecretField(value, name) ? keepMark(item) : copy(item, copies);
	}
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
	return copyPair(expected, actual, { pairs: new Map(), expected: new Map(), actual: new Map() });
}

interface PairCopies {
	/** By the expected and then by the actual object */
	pairs: Map<object, Map<object, ValuePair>>;
	/** Of objects without a counterpart */
	expected: Map<object, unknown>;
	actual: Map<object, unknown>;
}

function copyPair(expected: unknown, actual: unknown, copies: PairCopies): ValuePair {
	if (typeof expected === "string" && typeof actual === "string") return redactTexts(expected, actual);
	try {
		if (Array.isArray(expected) && Array.isArray(actual)) return copyLists(expected, actual, copies);
		if (isPlain(expected) && isPlain(actual)) return copyObjects(expected, actual, copies);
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
	for (const [name, value] of Object.entries(expected)) {
		const other = Object.hasOwn(actual, name) ? actual[name] : undefined;
		const isHidden = value != null && isSecretField(expected, name);
		const isOtherHidden = other != null && isSecretField(actual, name);
		if (isHidden && isOtherHidden) {
			first[name] = HIDDEN;
			second[name] = isDeepEqual(value, other, { strict: true }) ? HIDDEN : HIDDEN_OTHER;
			continue;
		}
		const pair = copyPair(value, other, copies);
		first[name] = isHidden ? HIDDEN : pair.expected;
		if (Object.hasOwn(actual, name)) second[name] = isOtherHidden ? HIDDEN : pair.actual;
	}
	for (const [name, value] of Object.entries(actual)) {
		if (Object.hasOwn(expected, name)) continue;
		second[name] = value != null && isSecretField(actual, name) ? HIDDEN : copy(value, copies.actual);
	}
	return result;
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
