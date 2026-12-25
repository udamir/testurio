/**
 * safe-stringify unit tests
 *
 * Tests for the zero-dep safeStringify + safeStringifyMultiline used by
 * the expect API in packages/core/src/components/base/expect/safe-stringify.ts.
 */

import { describe, expect, it } from "vitest";

import { renderDiff } from "../../packages/core/src/components/base/expect/diff";
import { safeStringify, safeStringifyMultiline } from "../../packages/core/src/components/base/expect/safe-stringify";

const M = 4096; // default max bytes

describe("safeStringify", () => {
	it("renders undefined as the literal 'undefined'", () => {
		expect(safeStringify(undefined, { maxBytes: M })).toBe("undefined");
	});

	it("renders primitives via JSON.stringify", () => {
		expect(safeStringify(null, { maxBytes: M })).toBe("null");
		expect(safeStringify(42, { maxBytes: M })).toBe("42");
		expect(safeStringify("hi", { maxBytes: M })).toBe('"hi"');
		expect(safeStringify(true, { maxBytes: M })).toBe("true");
	});

	it("renders bigint with trailing 'n' suffix", () => {
		expect(safeStringify(123n, { maxBytes: M })).toBe('"123n"');
	});

	it("renders functions with name when available", () => {
		const named = function foo(): void {};
		const anon = (): void => {};
		expect(safeStringify(named, { maxBytes: M })).toBe('"[Function: foo]"');
		// Arrow assigned to const inherits variable name, but at top level might be empty
		const result = safeStringify(anon, { maxBytes: M });
		expect(result.startsWith('"[Function')).toBe(true);
	});

	it("renders Map with __type tag and entries", () => {
		const m = new Map<string, number>([
			["a", 1],
			["b", 2],
		]);
		const out = safeStringify(m, { maxBytes: M });
		expect(out).toContain('"__type": "Map"');
		expect(out).toContain('"entries"');
		expect(out).toContain('"a"');
	});

	it("renders Set with __type tag and values", () => {
		const s = new Set<number>([1, 2, 3]);
		const out = safeStringify(s, { maxBytes: M });
		expect(out).toContain('"__type": "Set"');
		expect(out).toContain('"values"');
		expect(out).toContain("1");
	});

	it("renders Date as ISO", () => {
		const d = new Date("2026-06-05T00:00:00.000Z");
		const out = safeStringify(d, { maxBytes: M });
		expect(out).toContain('"__type": "Date"');
		expect(out).toContain('"2026-06-05T00:00:00.000Z"');
	});

	it("renders Error with name + message", () => {
		const e = new TypeError("nope");
		const out = safeStringify(e, { maxBytes: M });
		expect(out).toContain('"__type": "Error"');
		expect(out).toContain('"name": "TypeError"');
		expect(out).toContain('"message": "nope"');
	});

	it("handles circular references with [Circular]", () => {
		const obj: Record<string, unknown> = { a: 1 };
		obj.self = obj;
		const out = safeStringify(obj, { maxBytes: M });
		expect(out).toContain('"[Circular]"');
		// Does not throw.
	});

	it("truncates output beyond maxBytes with a marker", () => {
		const big = "x".repeat(10_000);
		const out = safeStringify(big, { maxBytes: 100 });
		expect(out).toContain("(truncated, original");
		expect(out.length).toBeLessThan(200);
	});
});

describe("safeStringifyMultiline", () => {
	it("delegates scalars to safeStringify (one-line)", () => {
		expect(safeStringifyMultiline(42, 0, 6, 256)).toBe("42");
		expect(safeStringifyMultiline("hi", 0, 6, 256)).toBe('"hi"');
		expect(safeStringifyMultiline(null, 0, 6, 256)).toBe("null");
	});

	it("uses single-line form when result fits in 60 chars", () => {
		const small = { a: 1 };
		expect(safeStringifyMultiline(small, 0, 6, 256)).toBe(safeStringify(small, { maxBytes: 256 }));
	});

	it("expands to multi-line indented form for larger structures", () => {
		const big = {
			id: 1,
			name: "Alice Wonderland",
			role: "administrator",
			extras: { city: "Wonder Town", zip: "00000" },
		};
		const out = safeStringifyMultiline(big, 0, 6, 256);
		expect(out).toContain("\n");
		expect(out).toContain('"name": "Alice Wonderland"');
		// Has opening brace at start and closing at end.
		expect(out.startsWith("{")).toBe(true);
		expect(out.endsWith("}")).toBe(true);
	});

	it("renders empty arrays and objects compactly", () => {
		expect(safeStringifyMultiline([], 0, 6, 256)).toBe("[]");
		expect(safeStringifyMultiline({}, 0, 6, 256)).toBe("{}");
	});

	it("caps depth and emits '…' marker beyond maxDepth", () => {
		// Build deeply nested object that won't collapse to one-line.
		const deep: Record<string, unknown> = {};
		let cur = deep;
		for (let i = 0; i < 10; i++) {
			cur.next = {
				padding: "x".repeat(80),
				wrapped: {},
			};
			cur = (cur.next as { padding: string; wrapped: Record<string, unknown> }).wrapped;
		}
		const out = safeStringifyMultiline(deep, 0, 3, 256);
		expect(out).toContain('"…"');
	});

	it("handles circular refs without infinite loop", () => {
		const obj: Record<string, unknown> = { padding: "x".repeat(80) };
		obj.self = obj;
		const out = safeStringifyMultiline(obj, 0, 6, 256);
		expect(out).toContain('"[Circular]"');
	});
});

describe("repeated values and cycles", () => {
	const shared = { city: "Wonder Town" };
	const value: Record<string, unknown> = { padding: "x".repeat(80), a: shared, b: shared };
	const cyclic: Record<string, unknown> = { ...value };
	cyclic.self = cyclic;
	const count = (text: string, part: string) => text.split(part).length - 1;

	it.each([
		["safeStringify", (v: unknown) => safeStringify(v, { maxBytes: M })],
		["safeStringifyMultiline", (v: unknown) => safeStringifyMultiline(v, 0, 6, 256)],
		["renderDiff", (v: unknown) => renderDiff(1, v)],
	])("T-HOK-32: %s prints a repeated object twice and only a cycle as [Circular]", (_, print) => {
		expect(count(print(value), "Wonder Town")).toBe(2);
		expect(print(value)).not.toContain("[Circular]");
		expect(count(print(cyclic), "Wonder Town")).toBe(2);
		expect(count(print(cyclic), "[Circular]")).toBe(1);
	});
});

describe("hostile values", () => {
	const fail = () => {
		throw new Error("no access");
	};
	const deep: Record<string, unknown> = {};
	let level = deep;
	for (let i = 0; i < 10_000; i++) {
		const next = {};
		level.next = next;
		level = next;
	}

	it.each<[string, unknown]>([
		["an object of depth 10,000", deep],
		["a string of 50 MB", Buffer.alloc(50_000_000, "x").toString("latin1")],
		["an array of 1 million entries", new Array(1_000_000).fill(1)],
		["a getter that throws", Object.defineProperty({ b: 1 }, "a", { enumerable: true, get: fail })],
		["a Proxy that throws", new Proxy({}, { get: fail, ownKeys: fail, getPrototypeOf: fail, has: fail })],
		["a null prototype", Object.assign(Object.create(null), { a: 1 })],
		["a toJSON that throws", { toJSON: fail }],
	])("T-USE-79: %s gives a short text without an exception", (_, value) => {
		const start = performance.now();
		const text = safeStringify(value, { maxBytes: 200 });
		const multiline = safeStringifyMultiline(value, 0, 6, 200);
		const elapsed = performance.now() - start;

		expect(text.length).toBeLessThan(300);
		expect(multiline.length).toBeLessThan(20_000);
		expect(elapsed).toBeLessThan(50);
	});

	it("T-USE-79: 1 million keys cost little more than the engine needs to list them", () => {
		const value: Record<string, number> = {};
		for (let i = 0; i < 1_000_000; i++) value[`k${i}`] = i;
		const time = (run: () => unknown) => {
			const start = performance.now();
			run();
			return performance.now() - start;
		};
		const text = safeStringify(value, { maxBytes: 200 });
		// Both are measured right after each other, because the load of the machine changes
		const extra = Array.from({ length: 5 }, () => {
			const list = time(() => Object.keys(value));
			return time(() => safeStringify(value, { maxBytes: 200 })) - list * 2;
		});

		expect(text.length).toBeLessThan(300);
		expect(Math.min(...extra)).toBeLessThan(50);
	});
});
