/** Errors that nobody waits for, in each try of the second test */

import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { failing, service } from "../../lib";
import { failsWith, has } from "./words";

const leave = () => {
	if (has("reject")) void Promise.reject(new Error("nobody waits"));
	if (has("text")) void Promise.reject("only a text");
	setTimeout(failsWith("throw", "thrown later"));
	// Vitest hears of them while the test runs
	return new Promise((resolve) => setTimeout(resolve, 50));
};

describe("Late", () => {
	const s = service("late");
	const test = scenarioTest({ components: s.components });
	test("Before", s.work("before"));
	test("Leaves", s.work("leaves", { during: leave, fails: failing(has("retry") ? 1 : 0) }));
	test("After", s.work("after"));
});
