import { scenarioTest } from "@testurio/vitest";
import { shop } from "../cases";

// @ts-expect-error - misspelled
scenarioTest({ component: shop.components });
