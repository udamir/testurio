/** An error while the second describe() is read */

import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "../../lib";
import { failsWith } from "./words";

describe("Good", () => {
	const s = service("good");
	const test = scenarioTest({ components: s.components });
	test("Passes", s.work("good"));
});

describe("Wrong", () => {
	const s = service("wrong");
	const test = scenarioTest({ components: s.components });
	test("Passes too", s.work("wrong"));
	failsWith("declare", "wrong option")();
});
