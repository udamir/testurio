import { scenarioTests } from "@testurio/vitest";
import { scenario } from "testurio";
import { logIn, shop } from "../cases";

scenarioTests(scenario({ name: "Shop", components: shop.components }), [logIn, []]);
