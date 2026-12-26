import { scenarioTests } from "@testurio/vitest";
import { scenario } from "testurio";
import { logIn, shop } from "../cases";

// @ts-expect-error - not a list
scenarioTests(scenario({ name: "Shop", components: shop.components }), logIn);
