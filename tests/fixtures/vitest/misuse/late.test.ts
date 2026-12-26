import { scenarioTest } from "@testurio/vitest";
import { it } from "vitest";
import { service } from "../lib";

const s = service("users");
const test = scenarioTest({ components: s.components });
test("Good", s.work("good"));

it("catches the error", () => {
	try {
		test("Too late", s.work("late"));
	} catch {}
	try {
		test.describe("Late group", () => {});
	} catch {}
});
it("does not catch it", () => {
	scenarioTest({ components: s.components });
});
