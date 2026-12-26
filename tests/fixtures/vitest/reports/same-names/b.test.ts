import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { failing, service } from "../../lib";

describe("Users", () => {
	const s = service("users b");
	const test = scenarioTest({ components: s.components });
	test("Get user", s.work("one", { fails: () => process.env.FAIL === "b" }));
	test("Second try", s.work("two", { fails: failing(1) }));
});
