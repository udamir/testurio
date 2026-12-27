import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { meet, service } from "./lib";

describe("Sequence", () => {
	const s = service("sequence");
	const test = scenarioTest({ components: s.components });
	test("a", s.work("a"));
	test("b", s.work("b"));
	test.describe("Batch", { concurrent: true }, () => {
		test("c", s.work("c", { during: () => meet("batch", 2) }));
		test("d", s.work("d", { during: () => meet("batch", 2) }));
	});
	test("e", s.work("e"));
});

describe("Together", () => {
	const s = service("together");
	const test = scenarioTest({ components: s.components, concurrent: true });
	const during = () => meet("together", 3);
	test("f", s.work("f", { during }));
	test.describe("Group 1", () => {
		test("g", s.work("g", { during }));
		test("h", s.work("h", { during: () => meet("groups", 2) }));
	});
	test.describe("Group 2", { stopOnFailure: true }, () => {
		test("i", s.work("i", { during }));
		test("j", s.work("j", { during: () => meet("groups", 2) }));
	});
});
