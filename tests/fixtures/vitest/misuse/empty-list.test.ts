import { scenarioTests } from "@testurio/vitest";
import { scenario } from "testurio";
import { describe } from "vitest";
import { shop } from "../cases";

describe("Shop", () => {
	scenarioTests(scenario({ name: "Shop", components: shop.components }), []);
});
