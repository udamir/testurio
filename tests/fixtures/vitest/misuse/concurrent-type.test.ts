import { scenarioTest } from "@testurio/vitest";
import { shop } from "../cases";

// @ts-expect-error - true or false
scenarioTest({ components: shop.components, concurrent: "yes" });
