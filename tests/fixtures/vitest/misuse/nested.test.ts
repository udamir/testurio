import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "../lib";

describe("Shop", () => {
	const s = service("users");
	const test = scenarioTest({ components: s.components });
	test.describe("Checkout", () => {
		test.describe("Card", () => {
			test("Pay", s.work("pay"));
		});
	});
});
