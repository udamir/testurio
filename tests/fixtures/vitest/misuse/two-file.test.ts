import { scenarioTest, scenarioTests } from "@testurio/vitest";
import { scenario } from "testurio";
import { logIn, shop } from "../cases";

scenarioTest({ components: shop.components });
scenarioTests(scenario({ name: "Orders", components: shop.components }), [logIn]);
