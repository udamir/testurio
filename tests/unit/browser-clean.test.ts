/**
 * T-36: what is hidden in a value of the test, and what the search for it costs.
 */

import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { cleanAll, cleaner } from "../../packages/browser/src/playwright-error";

const SECRET = "Sup3rS3cret";

/** An object as those of Playwright: large inside, and short for a report. It counts who looks inside. */
function large() {
	const looks = { count: 0 };
	const inner = {
		[inspect.custom]: () => {
			looks.count++;
			return "inner";
		},
		get text() {
			looks.count++;
			return SECRET;
		},
	};
	const fields = Object.fromEntries(Array.from({ length: 1000 }, (_, index) => [`field${index}`, inner]));
	return { looks, value: { ...fields, toJSON: () => ({ type: "Page" }) } };
}

describe("T-36: a value that a failed check shows", () => {
	it.each([
		["nothing was typed", []],
		["a secret was typed", [SECRET]],
	])("costs only what a report shows of it when %s", (_, texts) => {
		const { looks, value } = large();
		const failed = { actual: value, message: "failed" };
		cleanAll([failed], cleaner(texts));
		expect(looks.count).toBe(0);
		expect(failed.actual).toBe(value);
	});

	it("is not read when nothing was typed, and otherwise not again for each level", () => {
		const reads = { count: 0 };
		const deep = (level: number): object => ({
			get level() {
				reads.count++;
				return level === 0 ? SECRET : "";
			},
			...(level > 0 && { next: deep(level - 1) }),
		});
		const value = deep(50);
		const plain = { actual: value };
		cleanAll(plain, cleaner([]));
		expect([reads.count, plain.actual]).toEqual([0, value]);
		reads.count = 0;
		const hidden = { actual: value };
		cleanAll(hidden, cleaner([SECRET]));
		// One look and one copy, not one for each level
		expect(reads.count).toBeLessThanOrEqual(2 * 51);
		expect(inspect(hidden.actual, { depth: 100 })).not.toContain(SECRET);
		expect(inspect(hidden.actual, { depth: 100 })).toContain("***");
	});

	it("is cleaned in lists, maps, sets, errors and cycles, and the one of the test stays", () => {
		const make = () => {
			const value = {
				list: [SECRET, 1],
				map: new Map<string, unknown>([["a", { text: `is ${SECRET}` }]]),
				set: new Set([SECRET]),
				error: new Error(`bad ${SECRET}`),
				bytes: Buffer.from("bytes"),
				date: new Date(0),
				self: {},
			};
			value.self = value;
			return value;
		};
		const value = make();
		const holder = { actual: value };
		cleanAll(holder, cleaner([SECRET]));
		const shown = inspect(holder, { depth: 10 });
		expect(shown).not.toContain(SECRET);
		expect(shown.match(/\*\*\*/g)?.length).toBeGreaterThanOrEqual(4);
		expect(holder.actual.list).toEqual(["***", 1]);
		expect(holder.actual.date).toEqual(new Date(0));
		expect(value).toEqual(make());
	});

	it("of a class that writes itself as a text is that text only when it holds a secret", () => {
		const [plain, secret] = [new URL("http://localhost/a"), new URL(`http://localhost/a?x=${SECRET}`)];
		const holder = { actual: plain, expected: secret };
		cleanAll(holder, cleaner([SECRET]));
		expect(holder).toEqual({ actual: plain, expected: "http://localhost/a?x=***" });
	});

	it("an error that own code has caught shows no typed text, also when testurio knows none", () => {
		const holder = { actual: new Error('failed\n  - fill("own-secret")') };
		cleanAll(holder, cleaner([]));
		expect(holder.actual.message).toBe('failed\n  - fill("***")');
	});
});

describe("T-36: a text", () => {
	it.each([
		["/done?password=in", "/done?password=***"],
		["/done?password=in&a=1", "/done?password=***&a=1"],
		["signed in", "signed in"],
	])("of less than six characters: %s", (text, hidden) => {
		expect(cleaner(["in"])(text)).toBe(hidden);
	});

	const long = `tok_${"A1b2C3d4E5".repeat(300)}`;
	it.each([
		[`<div>signed in with ${long.slice(0, 34)}…</div>`, "<div>signed in with ***…</div>"],
		[`Received: "signed in with ${long.slice(0, 180)}..."`, 'Received: "signed in with ***..."'],
		[
			`{"a": "${long.slice(0, 200)}\n... (truncated, original more than 200 bytes)`,
			'{"a": "***\n... (truncated, original more than 200 bytes)',
		],
		[`passwords: ${long.slice(0, 3)}…`, "passwords: ***…"],
		["<div>a↵never-seen↵b</div>", "<div>a↵***↵b</div>"],
		["Loading...", "Loading..."],
		["not to be seen...", "not to be seen..."],
	])("whose end was cut shows no part of a secret: %s", (text, hidden) => {
		expect(cleaner([long, "never-seen"])(text)).toBe(hidden);
	});
});
