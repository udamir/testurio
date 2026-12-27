import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "./lib";

describe("Users", () => {
	const s = service("users");
	const test = scenarioTest({ components: s.components });
	test("a", s.work("a"));
	test("b", s.work("b"));
	test.describe("Checkout", { stopOnFailure: true }, () => {
		test("c", s.work("c"));
		test("d", s.work("d"));
	});
	test("e", s.work("e"));
});
