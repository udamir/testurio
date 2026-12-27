import { scenarioTests } from "@testurio/vitest";
import { describe } from "vitest";
import { make } from "./work";

const { scenario, testCases } = make("start");
describe("Work", () => scenarioTests(scenario, testCases));
