import { scenarioTest } from "@testurio/vitest";
import { hidden } from "./components";

const test = scenarioTest({ components: hidden.components });
test("Work a", hidden.work("a"));
