/** Vitest does not clean up after a file whose afterAll() fails */
import { scenarioTest } from "@testurio/vitest";
import { afterAll } from "vitest";
import { db } from "../components";

const test = scenarioTest({ components: db.components });
test("one", db.work("broken a"));
afterAll(() => {
	throw new Error("afterAll is broken");
});
