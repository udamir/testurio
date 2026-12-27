import { scenarioTests } from "@testurio/vitest";
import { scenario, testCase } from "testurio";
import { describe } from "vitest";
import { service } from "./lib";

const s = service("shared");
const shared = scenario({ name: "Shared", components: s.components });
const work = testCase("Work", s.work("work"));

describe.concurrent("One", () => {
	scenarioTests(shared, [work]);
});
describe.concurrent("Two", () => {
	scenarioTests(shared, [work]);
});
