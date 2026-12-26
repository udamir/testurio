import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "../lib";

describe("Users", () => {
	const s = service("skipped");
	const test = scenarioTest({ components: s.components });
	test.skip("Not ready", s.work("skipped"));
});
