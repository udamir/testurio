import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { failing, service } from "../lib";
import { db, proxy } from "./components";

describe("c one", () => {
	const own = service("own c");
	const test = scenarioTest({ components: [...proxy.components, ...db.components, ...own.components] });
	test("proxy", proxy.work("c 1", { fails: () => process.env.FAIL === "c" }));
	test("db", db.work("c 2", { fails: process.env.FLAKY === "c" ? failing(1) : undefined }));
	test("own", own.work("c 3"));
});

describe("c two", () => {
	const test = scenarioTest({ components: [...proxy.components, ...db.components] });
	test("proxy", proxy.work("c 4"));
});
