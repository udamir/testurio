import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { record, service } from "./lib";

describe("Users", () => {
	const s = service("users");
	const test = scenarioTest({ components: s.components, stopTimeout: 500, stop: () => record("cleanup") });
	test("Hangs", s.work("hangs", { during: () => new Promise(() => {}) })).after(s.work("after"));
	test("Later", s.work("later"));
});
