/**
 * Expected and actual value without secrets, with a mark where only a secret differs.
 */

import { redactPair, redactText, redactValue } from "testurio/internal";
import { expect, it } from "vitest";

const HIDDEN = "***";
const OTHER = "*** (other value)";

/** Neither side may show a secret */
function pairOf(expected: unknown, actual: unknown): { expected: unknown; actual: unknown } {
	const pair = redactPair(expected, actual);
	const seen = new Set<unknown>();
	const text = JSON.stringify(pair, (_, value: unknown) => {
		if (typeof value !== "object" || value === null) return value;
		if (seen.has(value)) return "[Circular]";
		seen.add(value);
		return value;
	});
	expect(text).not.toMatch(/s3cret|0ther/);
	return pair;
}

it("T-08: marks a secret that differs, at any depth", () => {
	expect(pairOf({ id: 1, password: "s3cret" }, { id: 1, password: "0ther" })).toEqual({
		expected: { id: 1, password: HIDDEN },
		actual: { id: 1, password: OTHER },
	});
	const nested = (token: string) => ({ users: [{ id: 1 }, { id: 2, session: { token } }] });
	expect(pairOf(nested("s3cret"), nested("0ther"))).toEqual({ expected: nested(HIDDEN), actual: nested(OTHER) });
	expect(pairOf({ token: { value: "s3cret" } }, { token: { value: "0ther" } }).actual).toEqual({ token: OTHER });
});

it("T-08: does not mark equal secrets, whatever else differs", () => {
	expect(pairOf({ id: 1, password: "s3cret" }, { id: 2, password: "s3cret" })).toEqual({
		expected: { id: 1, password: HIDDEN },
		actual: { id: 2, password: HIDDEN },
	});
	expect(pairOf({ token: ["s3cret"] }, { token: ["s3cret"] }).actual).toEqual({ token: HIDDEN });
	expect(pairOf("token=s3cret&page=1", "token=s3cret&page=2")).toEqual({
		expected: "token=***&page=1",
		actual: "token=***&page=2",
	});
});

it.each([
	["token=s3cret&page=1", "token=0ther&page=1", `token=${OTHER}&page=1`],
	["postgres://me:s3cret@db/users", "postgres://me:0ther@db/users", `postgres://me:${OTHER}@db/users`],
	['{"password":"s3cret","id":1}', '{"password":"0ther","id":1}', `{"password":"${OTHER}","id":1}`],
	["authorization: Bearer s3cret", "authorization: Bearer 0ther", `authorization: ${OTHER}`],
	[
		"-----BEGIN PRIVATE KEY-----\ns3cret\n-----END PRIVATE KEY-----",
		"-----BEGIN PRIVATE KEY-----\n0ther\n-----END PRIVATE KEY-----",
		OTHER,
	],
	// Only the second one differs
	["token=s3cret password=s3cret", "token=s3cret password=0ther", `token=*** password=${OTHER}`],
	// Inside of a part that is hidden as a whole
	['"secret":"redis://a:s3cret@h"', '"secret":"redis://a:0ther@h"', `"secret":"${OTHER}"`],
])("T-08: marks the part of a text that differs: %s", (expected, actual, marked) => {
	expect(pairOf(expected, actual)).toEqual({ expected: marked.replaceAll(OTHER, HIDDEN), actual: marked });
	expect(pairOf(expected, expected).actual).toBe(marked.replaceAll(OTHER, HIDDEN));
});

it("T-08: a secret on one side only is hidden without a mark", () => {
	expect(pairOf({ id: 1 }, { id: 1, password: "0ther" })).toEqual({
		expected: { id: 1 },
		actual: { id: 1, password: HIDDEN },
	});
	expect(pairOf({ password: "s3cret" }, { password: null })).toEqual({
		expected: { password: HIDDEN },
		actual: { password: null },
	});
	expect(pairOf([{ token: "s3cret" }], []).expected).toEqual([{ token: HIDDEN }]);
	expect(pairOf("no secret", "token=0ther").actual).toBe("token=***");
	expect(pairOf({ password: "s3cret" }, "password=0ther").actual).toBe("password=***");
});

it("T-08: entries of a Map are compared like fields", () => {
	const session = (token: string, id: number) =>
		new Map<string, unknown>([
			["token", token],
			["id", id],
		]);
	const pair = redactPair(session("s3cret", 1), session("0ther", 2));
	expect(pair).toEqual({ expected: session(HIDDEN, 1), actual: session(OTHER, 2) });
	expect(redactPair(new Map(), session("0ther", 2)).actual).toEqual(session(HIDDEN, 2));
});

it("T-08: cycles end, and what cannot be read is named", () => {
	const ring = (token: string) => {
		const value: Record<string, unknown> = { token };
		value.self = value;
		return value;
	};
	const { expected, actual } = pairOf(ring("s3cret"), ring("0ther"));
	expect(expected).toMatchObject({ token: HIDDEN, self: { token: HIDDEN } });
	expect(actual).toMatchObject({ token: OTHER, self: { token: OTHER } });

	const unreadable = {
		get id(): number {
			throw new Error("s3cret");
		},
	};
	expect(pairOf({ id: 1 }, unreadable)).toEqual({ expected: { id: 1 }, actual: "[Unreadable]" });
	const date = new Date(0);
	expect(pairOf({ at: date }, { at: date }).actual).toEqual({ at: date });
});

/** The whole text without any mark is what redactValue() makes of it */
function expectAsHidden(expected: string, actual: string): void {
	const pair = redactPair({ text: expected, token: expected }, { text: actual, token: actual });
	expect(JSON.parse(JSON.stringify(pair.actual).replaceAll(OTHER, HIDDEN))).toEqual(
		redactValue({ text: actual, token: actual })
	);
	expect(pair.expected).toEqual(redactValue({ text: expected, token: expected }));
}

it("T-08: hides as much as redactText(), also where one secret holds another", () => {
	const text = (password: string, key: string) => `secret=https://me:${password}@hooks.example/${key}`;
	expect(pairOf(text("s3cret", "s3cret-key"), text("0ther", "0ther-key")).actual).toBe(`secret=${OTHER}`);
	expectAsHidden("token=postgres://me:pw1@host1/a", "token=postgres://me:pw2@host2/b");

	let seed = 11;
	const random = (limit: number) => {
		seed = (seed * 1103515245 + 12345) % 2 ** 31;
		return Math.floor(seed / 256) % limit;
	};
	const parts = [
		"password=",
		"token: ",
		'"token":"',
		"Authorization: ",
		" ",
		'"',
		"'",
		'\\"',
		"\n",
		"&",
		",",
		"cookie=",
	];
	parts.push("http://u:PW1@h/", "http://u:PW2@h/", "S1", "S2", "S3", "secret", "x");
	parts.push("-----BEGIN PRIVATE KEY-----", "-----END PRIVATE KEY-----");
	const randomText = () => Array.from({ length: 1 + random(8) }, () => parts[random(parts.length)]).join("");
	for (let count = 0; count < 5000; count++) {
		const expected = randomText();
		expectAsHidden(expected, random(2) ? randomText() : expected.replace(/S1|PW1/, "S2"));
	}
});

it("T-08: the mark stays when its text is redacted once more", () => {
	const { actual } = redactPair(
		{ password: "a", header: "authorization: a", query: "token=a&page=1" },
		{ password: "b", header: "authorization: b", query: "token=b&page=1" }
	);
	expect(redactValue(actual)).toEqual(actual);
	expect(actual).toEqual({ password: OTHER, header: `authorization: ${OTHER}`, query: `token=${OTHER}&page=1` });
	expect(redactText(`"token":"${OTHER}"`)).toBe(`"token":"${OTHER}"`);
	expect(redactValue({ password: `${OTHER}0ther` })).toEqual({ password: HIDDEN });
});
