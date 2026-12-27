/** Everything that could be mixed up: equal names, one object twice, tries, and test cases at the same time */

import { scenarioTest, scenarioTests } from "@testurio/vitest";
import { scenario, testCase } from "testurio";
import { describe } from "vitest";
import { failing, service } from "../lib";
import { during } from "./during";

for (const place of ["one", "two"]) {
	describe(place, () => {
		describe("Users", () => {
			const users = service(`users ${place}`);
			const test = scenarioTest({ components: users.components, concurrent: true });
			test.describe("First", () => test("Get user", users.work(`other ${place} first`, { during })));
			test.describe("Second", () =>
				test("Get user", users.work(`other ${place} second`, { during, fails: failing(1) })));
		});
	});
}

describe("Twice", () => {
	const shop = service("shop");
	const order = testCase("Order", shop.work("order", { during }));
	scenarioTests(scenario({ name: "Shop", components: shop.components }), [order, order]);
});
