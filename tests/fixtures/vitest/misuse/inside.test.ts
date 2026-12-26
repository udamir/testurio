import { scenarioTest } from "@testurio/vitest";
import { shop } from "../cases";

const test = scenarioTest({ name: "Shop", components: shop.components });
test.describe("Checkout", () => {
	scenarioTest({ name: "Card", components: shop.components });
});
