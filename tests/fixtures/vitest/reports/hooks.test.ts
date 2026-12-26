/** Only Vitest knows why these fail */

import { scenarioTest } from "@testurio/vitest";
import { afterAll, afterEach, describe, expect } from "vitest";
import { service } from "../lib";

describe("Hook of a test", () => {
	const s = service("each");
	const test = scenarioTest({ components: s.components });
	afterEach(() => {
		throw new Error("afterEach is broken");
	});
	test("Passes in testurio", s.work("one"));
});

describe("Soft check", () => {
	const s = service("soft");
	const test = scenarioTest({ components: s.components });
	test("Soft", s.work("one", { during: () => expect.soft(1).toBe(2) }));
});

describe("Hook of the describe()", () => {
	const s = service("all");
	const test = scenarioTest({ components: s.components });
	afterAll(() => {
		throw new Error("afterAll is broken");
	});
	test("Passes", s.work("one"));
});
