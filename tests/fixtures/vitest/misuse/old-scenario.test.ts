import { scenarioTests } from "@testurio/vitest";
import { TestScenario } from "testurio";
import { logIn, shop } from "../cases";

class OldScenario extends TestScenario {}
// As testurio 0.9 had it
Object.defineProperty(OldScenario.prototype, "session", { value: undefined });
scenarioTests(new OldScenario({ name: "Shop", components: shop.components }), [logIn]);
