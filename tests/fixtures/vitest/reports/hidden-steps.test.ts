/** With a filter for the last one the others run inside of its test */

import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "../lib";

describe("Shop", () => {
	const s = service("shop");
	const test = scenarioTest({ components: s.components });
	test.describe("Checkout", { stopOnFailure: true }, () => {
		test("Log in", s.work("log in"));
		test("Order", s.work("order", { fails: () => process.env.FAIL === "Order" }));
		test("Pay", s.work("pay"));
	});
});
