import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { failing, service } from "../lib";
import { db, proxy } from "./components";

describe("b one", () => {
	const own = service("own b");
	const test = scenarioTest({ components: [...proxy.components, ...db.components, ...own.components] });
	test("proxy", proxy.work("b 1", { fails: () => process.env.FAIL === "b" }));
	test("db", db.work("b 2", { fails: process.env.FLAKY === "b" ? failing(1) : undefined }));
	test("own", own.work("b 3"));
});

describe("b two", () => {
	const test = scenarioTest({ components: [...proxy.components, ...db.components] });
	test("proxy", proxy.work("b 4"));
});
