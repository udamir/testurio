/** With a filter for the last one the others run inside of its test */

import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "../lib";
import { during } from "./during";

describe("Shop", () => {
	const s = service("shop");
	const test = scenarioTest({ components: s.components });
	test.describe("Checkout", { stopOnFailure: true }, () => {
		test("Log in", s.work("log in", { during }));
		test("Order", s.work("order", { during, fails: () => process.env.FAIL === "Order" }));
		test("Pay", s.work("pay", { during }));
	});
});
