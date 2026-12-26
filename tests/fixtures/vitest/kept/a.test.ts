import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { failing, service } from "../lib";
import { db, proxy } from "./components";

describe("a one", () => {
	const own = service("own a");
	const test = scenarioTest({ components: [...proxy.components, ...db.components, ...own.components] });
	test("proxy", proxy.work("a 1", { fails: () => process.env.FAIL === "a" }));
	test("db", db.work("a 2", { fails: process.env.FLAKY === "a" ? failing(1) : undefined }));
	test("own", own.work("a 3"));
});

describe("a two", () => {
	const test = scenarioTest({ components: [...proxy.components, ...db.components] });
	test("proxy", proxy.work("a 4"));
});
