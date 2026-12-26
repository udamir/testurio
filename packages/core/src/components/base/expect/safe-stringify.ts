import { isSecretField, isSecretKey, printBytes, printWebBody } from "../../../errors/redact";
import { isWebBody } from "../../../web-values";

export interface SafeStringifyOpts {
	maxBytes: number;
	/** Fields whose value is printed as "***" */
	hide?: (holder: object, name: string) => boolean;
	/** Called for every string value before it is printed */
	redact?: (text: string) => string;
}

/** Levels of nested values that are printed */
const MAX_DEPTH = 100;
/** Entries of one level in the multi-line form */
const MAX_ENTRIES = 50;

/** Thrown by the printer at its limit, so that the rest of the value is not read */
const FULL = Symbol("full");

/**
 * JSON text of any value, cut at `maxBytes` with a note about it. Without a cut it can be parsed,
 * unless the value is undefined itself.
 *
 * Reads only as much of the value as it prints and never throws. An object that is used twice is
 * printed twice; only a cycle gives "[Circular]".
 */
export function safeStringify(value: unknown, opts: SafeStringifyOpts): string {
	if (value === undefined) return "undefined";
	const printer = new Printer(opts);
	try {
		printer.print(value, 0);
	} catch (error) {
		if (error !== FULL) throw error;
	}
	const bytes = Buffer.byteLength(printer.text, "utf8");
	if (bytes <= opts.maxBytes) return printer.text;
	const original = typeof value === "string" ? `${value.length} characters` : `more than ${opts.maxBytes} bytes`;
	return `${printer.text.slice(0, opts.maxBytes)}\n... (truncated, original ${original})`;
}

class Printer {
	text = "";
	private readonly opts: SafeStringifyOpts;
	/** Objects from the root to the current value */
	private readonly path = new Set<object>();

	constructor(opts: SafeStringifyOpts) {
		this.opts = opts;
	}

	print(value: unknown, depth: number): void {
		if (typeof value !== "object" || value === null) {
			this.write(this.scalar(value));
		} else if (this.path.has(value)) {
			this.write('"[Circular]"');
		} else if (depth >= MAX_DEPTH) {
			this.write('"…"');
		} else {
			this.printObject(value, depth);
		}
	}

	private printObject(value: object, depth: number): void {
		this.path.add(value);
		try {
			const plain = unwrap(value);
			if (typeof plain === "object" && plain !== null) this.printEntries(plain, depth);
			else this.write(this.scalar(plain));
		} catch (error) {
			if (error === FULL) throw error;
			// A Proxy, or a class with fields that cannot be listed
			this.write('"[Unreadable]"');
		} finally {
			this.path.delete(value);
		}
	}

	private printEntries(value: object, depth: number): void {
		const list = Array.isArray(value);
		const indent = `\n${"  ".repeat(depth + 1)}`;
		let separator = list ? "[" : "{";
		for (const name of list ? value.keys() : ownNames(value)) {
			const entry = read(value, name);
			if (!list && (entry === undefined || typeof entry === "symbol")) continue;
			this.write(separator + indent);
			if (!list) this.write(`${JSON.stringify(name)}: `);
			separator = ",";
			if (this.opts.hide?.(value, String(name)) || isSecretBytes(value, name, entry)) this.write('"***"');
			else this.print(entry ?? null, depth + 1);
		}
		if (separator === ",") this.write(`\n${"  ".repeat(depth)}${list ? "]" : "}"}`);
		else this.write(list ? "[]" : "{}");
	}

	private scalar(value: unknown): string {
		if (typeof value === "string") {
			const text = value.slice(0, this.opts.maxBytes + 1);
			return JSON.stringify(this.opts.redact?.(text) ?? text);
		}
		if (typeof value === "bigint") return `"${value}n"`;
		if (typeof value === "function") return `"[Function${value.name ? `: ${value.name}` : ""}]"`;
		if (typeof value === "symbol") return JSON.stringify(String(value));
		// undefined comes from toJSON() only
		return JSON.stringify(value) ?? "null";
	}

	private write(text: string): void {
		this.text += text;
		if (this.text.length > this.opts.maxBytes) throw FULL;
	}
}

/** The printed form of the classes of JavaScript, and what `toJSON()` gives for the others */
function unwrap(value: object): unknown {
	if (value instanceof Map) {
		// Always: nobody finds the secret of an entry in the text
		const entries = Array.from(value, ([key, item]) => [key, item != null && isSecretKey(value, key) ? "***" : item]);
		return { __type: "Map", entries };
	}
	if (value instanceof Set) return { __type: "Set", values: Array.from(value.values()) };
	if (value instanceof Date) return { __type: "Date", iso: Number.isNaN(value.getTime()) ? null : value.toISOString() };
	if (value instanceof RegExp) return String(value);
	if (value instanceof Error) return { __type: "Error", name: value.name, message: value.message };
	if (value instanceof Uint8Array) return printBytes(value);
	if (isWebBody(value)) return printWebBody(value);
	if (!("toJSON" in value) || typeof value.toJSON !== "function") return value;
	try {
		return value.toJSON();
	} catch (error) {
		return `[toJSON() threw ${error}]`;
	}
}

/** Hidden always, as in a Map: the text shows only hex, where nobody finds a secret */
function isSecretBytes(holder: object, name: string | number, value: unknown): boolean {
	return value instanceof Uint8Array && isSecretField(holder, String(name));
}

function* ownNames(value: object): Generator<string> {
	// Object.keys() would build a list of all names first
	for (const name in value) {
		if (Object.hasOwn(value, name)) yield name;
	}
}

function read(value: object, name: string | number): unknown {
	try {
		return Reflect.get(value, name);
	} catch (error) {
		return `[Threw ${error}]`;
	}
}

/**
 * Indented multi-line variant used by the diff renderer for nested objects.
 *
 * - Scalars and small (one-line ≤ 60 chars) structures fall back to safeStringify.
 * - Larger structures expand to indented multi-line form.
 * - Depth capped at maxDepth — emits "…" beyond.
 * - Circular refs emit "[Circular]".
 */
export function safeStringifyMultiline(value: unknown, depth: number, maxDepth: number, maxLeafBytes: number): string {
	const path = new Set<object>();
	return walk(value, depth);

	function walk(v: unknown, d: number): string {
		if (typeof v === "object" && v !== null && path.has(v)) return '"[Circular]"';
		const short = safeStringify(v, { maxBytes: maxLeafBytes });
		if (short.length <= 60 || !isExpandable(v)) return short;
		if (d >= maxDepth) return '"…"';

		path.add(v);
		const list = Array.isArray(v);
		const indent = "  ".repeat(d + 1);
		const lines: string[] = [];
		for (const name of list ? v.keys() : ownNames(v)) {
			if (lines.length === MAX_ENTRIES) {
				lines.push(`${indent}"…"`);
				break;
			}
			const item = read(v, name);
			const entry = isSecretBytes(v, name, item) ? '"***"' : walk(item, d + 1);
			lines.push(list ? `${indent}${entry}` : `${indent}${JSON.stringify(name)}: ${entry}`);
		}
		path.delete(v);
		const closeIndent = "  ".repeat(d);
		return list ? `[\n${lines.join(",\n")}\n${closeIndent}]` : `{\n${lines.join(",\n")}\n${closeIndent}}`;
	}
}

/** Arrays and objects without a printed form of their own */
function isExpandable(value: unknown): value is object {
	try {
		return typeof value === "object" && value !== null && unwrap(value) === value;
	} catch {
		return false;
	}
}
