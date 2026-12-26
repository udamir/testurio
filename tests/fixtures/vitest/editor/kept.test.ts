import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { db, proxy } from "../kept/components";

const components = [...proxy.components, ...db.components];

describe("First", () => {
	const test = scenarioTest({ components });
	test("One", proxy.work("first one"));
	test("Two", db.work("first two"));
});

describe("Second", () => {
	const test = scenarioTest({ components });
	test("Three", proxy.work("second three"));
});
