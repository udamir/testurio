import { type ScenarioTest, scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "../lib";

const s = service("users");
let test: ScenarioTest;
describe("Users", () => {
	test = scenarioTest({ components: s.components });
	test("Good", s.work("good"));
});
describe("Orders", () => {
	test("Get user", s.work("get user"));
});
