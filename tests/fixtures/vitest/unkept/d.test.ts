import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { db } from "../kept/components";

describe("d", () => {
	const test = scenarioTest({ components: db.components });
	test("db", db.work("d"));
});
