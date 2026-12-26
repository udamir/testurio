/** Hooks of the user that fail beside, below and around a scenario */

import { scenarioTest } from "@testurio/vitest";
import { afterAll, beforeAll, describe } from "vitest";
import { service } from "../lib";

const fails = (text: string) => () => {
	throw new Error(text);
};

describe("Before all", () => {
	const s = service("beside");
	const test = scenarioTest({ components: s.components });
	beforeAll(fails("no data"));
	test("Does not run", s.work("one"));
});

describe("Groups", () => {
	const s = service("groups");
	const test = scenarioTest({ components: s.components });
	describe("one", () => {
		afterAll(fails("not cleaned"));
		test("Passes", s.work("one"));
	});
	describe("two", () => {
		beforeAll(fails("no rows"));
		test("Does not run", s.work("two"));
	});
});

describe("No text", () => {
	const s = service("no text");
	const test = scenarioTest({ components: s.components });
	afterAll(fails(""));
	test("Passes", s.work("one"));
});

describe("Two errors", () => {
	const s = service("two errors", { stopError: "still in use" });
	const test = scenarioTest({ components: s.components });
	describe("group", () => {
		// A part of the text of the other one
		afterAll(fails("in use"));
		test("Passes", s.work("one"));
	});
});

describe("Around", () => {
	beforeAll(fails("no server"));
	describe("Inner", () => {
		const s = service("inner");
		const test = scenarioTest({ components: s.components });
		test("Does not run", s.work("one"));
	});
	describe.skip("Skipped", () => {
		const s = service("skipped");
		const test = scenarioTest({ components: s.components });
		test("Never", s.work("one"));
	});
});
