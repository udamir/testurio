import { scenarioTest } from "@testurio/vitest";
import { shop } from "../cases";

// @ts-expect-error - no option any more
scenarioTest({ components: shop.components, parallel: true });
