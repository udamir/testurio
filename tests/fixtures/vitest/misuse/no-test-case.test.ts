import { scenarioTests } from "@testurio/vitest";
import { scenario } from "testurio";
import { shop } from "../cases";

// @ts-expect-error - a function is no test case
scenarioTests(scenario({ name: "Shop", components: shop.components }), [shop.work("x")]);
