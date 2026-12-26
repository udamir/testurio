import { scenarioTest } from "@testurio/vitest";
import { shop } from "../cases";

const test = scenarioTest({ components: shop.components });
test("", shop.work("x"));
