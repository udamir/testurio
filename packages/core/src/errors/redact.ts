/**
 * Removes secrets from texts and values before anybody sees them.
 */

const HIDDEN = "***";
const SECRET_NAME =
	/^(?:.*(?:password|passwd|passphrase|secret|token|api[-_]?key)|(?:proxy-)?authorization|(?:set-)?cookie|private[-_]?key)$/i;
const SECRET_WORD =
	"[\\w-]*(?:password|passwd|passphrase|secret|token|api[-_]?key|private[-_]?key)|(?:proxy-)?authorization|(?:set-)?cookie";

const PEM_KEY = /-----BEGIN ([A-Z ]*)PRIVATE KEY-----[\s\S]*?(?:-----END \1PRIVATE KEY-----|$)/g;
const URL_PASSWORD = /(?<![a-z\d+.-])([a-z][a-z\d+.-]*:\/\/[^\s:/?#@"']*):[^\s/?#"']*@/gi;
/** `"password": "x"` of JSON and of printed objects; the backslash is for JSON inside of JSON */
const QUOTED = new RegExp(
	`(?<![\\w-])((?:\\\\?["'])?(?:${SECRET_WORD})(?:\\\\?["'])?\\s*[:=]\\s*)(\\\\?["'])[\\s\\S]*?(?:\\2|$)`,
	"gi"
);
const HEADER = /\b((?:proxy-)?authorization|(?:set-)?cookie)(\s*:\s*)(?!["'\\*])[^\r\n"']+/gi;
const PLAIN = new RegExp(`((?:^|[^\\w-])(?:${SECRET_WORD})\\s*[=:]\\s*)(?!\\\\?["']|\\*{3})[^\\s&,;"'}\\])]+`, "gi");

/** Every pattern above needs one of these. Most texts have none, and the search for one is fast in large ones. */
const MAY_HAVE_SECRET = /pass|secret|token|key|authorization|cookie|:\/\//i;

/** Hide secrets in a text. `known` are secrets of the component that a driver may repeat in its texts. */
export function redactText(text: string, known: readonly string[] = []): string {
	let result = text;
	for (const secret of known) {
		if (secret) result = result.replaceAll(secret, HIDDEN);
	}
	if (!MAY_HAVE_SECRET.test(result)) return result;
	return result
		.replace(PEM_KEY, HIDDEN)
		.replace(URL_PASSWORD, `$1:${HIDDEN}@`)
		.replace(QUOTED, `$1$2${HIDDEN}$2`)
		.replace(HEADER, `$1$2${HIDDEN}`)
		.replace(PLAIN, `$1${HIDDEN}`);
}

/** A copy of plain objects and arrays without secrets; other objects stay what they are */
export function redactValue(value: unknown): unknown {
	return copy(value, new Map());
}

/** Whether the field `name` of `holder` is a secret. `key` alone is a normal field, for example of a Kafka message. */
export function isSecretField(holder: object, name: string): boolean {
	return SECRET_NAME.test(name) || (name === "key" && ("cert" in holder || "ca" in holder));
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
	const prototype: unknown = Object.getPrototypeOf(value);
	if (prototype !== Object.prototype && prototype !== null) return value;

	const result: Record<string, unknown> = {};
	copies.set(value, result);
	for (const [name, item] of Object.entries(value)) {
		result[name] = item != null && isSecretField(value, name) ? HIDDEN : copy(item, copies);
	}
	return result;
}
