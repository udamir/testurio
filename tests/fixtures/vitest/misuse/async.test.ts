import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "../lib";

describe("Users", () => {
	const s = service("users");
	const test = scenarioTest({ components: s.components });
	// @ts-expect-error - an async function is not allowed
	test("Async", async () => {}).tags("still works");
	// @ts-expect-error - nor one that returns a promise
	test("Promise", () => Promise.resolve());
	test("Good", s.work("good"));
});
