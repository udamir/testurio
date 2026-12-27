/** Hooks of the user that fail after the scenario inside of them */

import { scenarioTest } from "@testurio/vitest";
import { afterAll, describe } from "vitest";
import { service } from "../../lib";
import { failsWith } from "./words";

describe("Around", () => {
	afterAll(failsWith("hook", "not cleaned"));
	describe("Inner", () => {
		const s = service("inner");
		const test = scenarioTest({ components: s.components });
		test("Passes", s.work("one"));
	});
});
afterAll(failsWith("hook", "file not cleaned"));
