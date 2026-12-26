/**
 * renderDiff (zero-dep, ANSI-colored, multi-line pretty-printed)
 *
 * Produces a human-readable structural diff between two values. Used by
 * collection matchers (toEqual / toStrictEqual / toMatchObject) to populate
 * the Diff: block in the failure message.
 *
 * It has colours unless NO_COLOR is set (https://no-color.org). Reporters that
 * don't render them can use stripVTControlCharacters() of node:util.
 *
 * Depth capped at MAX_DEPTH; beyond emits dimmed "…".
 * Whole-diff cap so that the failure message stays below 4 kB.
 */

import { isSecretField, redactFieldPair, redactPair, type ValuePair } from "../../../errors/redact";
import { isDeepEqual } from "./deep-equal";
import { safeStringify, safeStringifyMultiline } from "./safe-stringify";

const color = (code: number) => (text: string) => (process.env.NO_COLOR ? text : `\x1b[${code}m${text}\x1b[0m`);
const red = color(31);
const green = color(32);
const dim = color(2);

const INDENT = "  ";
const MAX_DEPTH = 6;
const MAX_LEAF_BYTES = 256;
const MAX_DIFF_BYTES = 2400;
const SAME_TEXT = "(differs in a part that is not shown)";

export function renderDiff(expected: unknown, actual: unknown): string {
	let out: string;
	if (!isStructured(expected) || !isStructured(actual)) {
		out = leafLines(redactPair(expected, actual), INDENT, "", 1).join("\n");
	} else {
		const lines: string[] = [];
		walkDiff(expected, actual, 0, lines);
		out = lines.length === 0 ? dim("(values are equal? unexpected diff path)") : lines.join("\n");
	}
	if (Buffer.byteLength(out, "utf8") > MAX_DIFF_BYTES) {
		return `${out.slice(0, MAX_DIFF_BYTES)}\n${dim("... (diff truncated)")}`;
	}
	return out;
}

function walkDiff(e: unknown, a: unknown, depth: number, lines: string[]): void {
	const pad = INDENT.repeat(depth + 1);

	if (depth >= MAX_DEPTH) {
		lines.push(`${pad}${dim("…")}`);
		return;
	}

	if (Array.isArray(e) && Array.isArray(a)) {
		lines.push(`${pad}[`);
		const len = Math.max(e.length, a.length);
		for (let i = 0; i < len; i++) {
			const ev = e[i];
			const av = a[i];
			if (isDeepEqual(ev, av, { strict: false })) {
				lines.push(`${pad}${INDENT}${dim(`[${i}]: (equal)`)}`);
			} else if (isStructured(ev) && isStructured(av)) {
				lines.push(`${pad}${INDENT}[${i}]:`);
				walkDiff(ev, av, depth + 1, lines);
			} else {
				lines.push(...leafLines(redactPair(ev, av), pad + INDENT, `[${i}]: `, depth + 1));
			}
		}
		lines.push(`${pad}]`);
		return;
	}

	if (isPlainObject(e) && isPlainObject(a)) {
		lines.push(`${pad}{`);
		const keys = Array.from(new Set([...Object.keys(e), ...Object.keys(a)]));
		for (const k of keys) {
			const ev = e[k];
			const av = a[k];
			if (isDeepEqual(ev, av, { strict: false })) {
				lines.push(`${pad}${INDENT}${dim(`${k}: (equal)`)}`);
			} else if (isStructured(ev) && isStructured(av) && !isSecretField(e, k) && !isSecretField(a, k)) {
				lines.push(`${pad}${INDENT}${k}:`);
				walkDiff(ev, av, depth + 1, lines);
			} else {
				lines.push(...leafLines(redactFieldPair(e, a, k), pad + INDENT, `${k}: `, depth + 1));
			}
		}
		lines.push(`${pad}}`);
		return;
	}

	// Type mismatch between structured/unstructured at this level — emit leaf form.
	lines.push(...leafLines(redactPair(e, a), pad, "", depth + 1));
}

function leafLines({ expected, actual }: ValuePair, pad: string, name: string, depth: number): string[] {
	const [before, after] = [prettyValue(expected, depth), prettyValue(actual, depth)];
	// For example a long text that is cut, or bytes in a Set
	const hint = before === after ? ` ${SAME_TEXT}` : "";
	return [`${pad}${red(`- ${name}${before}`)}`, `${pad}${green(`+ ${name}${after}${hint}`)}`];
}

function isStructured(v: unknown): v is object {
	return (
		typeof v === "object" &&
		v !== null &&
		!(v instanceof Date) &&
		!(v instanceof RegExp) &&
		!(v instanceof Map) &&
		!(v instanceof Set) &&
		!(v instanceof Uint8Array) &&
		!(v instanceof Error)
	);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
	return isStructured(v) && !Array.isArray(v);
}

function prettyValue(v: unknown, depth: number): string {
	if (v === null || typeof v !== "object") {
		return safeStringify(v, { maxBytes: MAX_LEAF_BYTES });
	}
	const oneLine = safeStringify(v, { maxBytes: MAX_LEAF_BYTES });
	if (oneLine.length <= 60) return oneLine;
	return safeStringifyMultiline(v, depth, MAX_DEPTH, MAX_LEAF_BYTES);
}
