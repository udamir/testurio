import { scenarioTest } from "@testurio/vitest";
import { describe, it } from "vitest";
import { service } from "../lib";

describe("Users", () => {
	const s = service("skipped");
	const test = scenarioTest({ components: s.components });
	test.skip("Not ready", s.work("skipped"));
	it("Skips itself", ({ skip }) => skip("no license"));
});
