import { scenarioTest } from "@testurio/vitest";
import { shop } from "../cases";

// @ts-expect-error - belongs to test.describe()
scenarioTest({ components: shop.components, stopOnFailure: true });
