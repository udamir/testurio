import { scenarioTests } from "@testurio/vitest";
import { scenario } from "testurio";
import { logIn, order, shop } from "../cases";

// @ts-expect-error - needs a list of its own
scenarioTests(scenario({ name: "Shop", components: shop.components }), [logIn, order], { stopOnFailure: true });
