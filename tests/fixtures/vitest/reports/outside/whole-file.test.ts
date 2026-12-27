/** The scenario belongs to the file, whose last describe() cannot be read */

import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "../../lib";
import { failsWith } from "./words";

const s = service("whole file");
const test = scenarioTest({ name: "Whole file", components: s.components });
test("Passes", s.work("whole file"));

describe("Wrong", () => {
	test("Passes too", s.work("wrong group"));
	failsWith("whole-file", "wrong group")();
});
