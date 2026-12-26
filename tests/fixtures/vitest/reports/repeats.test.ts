/** The last try is not the one that decides */

import { scenarioTest } from "@testurio/vitest";
import { expect } from "testurio";
import { afterEach, describe } from "vitest";
import { failing, service } from "../lib";

describe("Repeats", { repeats: 2 }, () => {
	const s = service("repeats");
	const test = scenarioTest({ components: s.components });
	test("First fails", s.work("one", { fails: failing(1) }));
	test("All pass", s.work("two"));
});

describe("Expected to fail", { fails: true }, () => {
	const s = service("expected");
	const test = scenarioTest({ components: s.components });
	test("Fails", s.work("one", { fails: () => true }));
	test("Passes", s.work("two"));
});

describe("Check in a hook", () => {
	const s = service("hook");
	const test = scenarioTest({ components: s.components });
	afterEach(() => expect(1).toBe(2));
	test("Passes in testurio", s.work("one"));
});
