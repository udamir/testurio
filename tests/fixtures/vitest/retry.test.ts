import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { failing, record, service } from "./lib";

describe("Users", () => {
	const users = service("users");
	const test = scenarioTest({ components: users.components, concurrent: true, init: () => record("init") });
	test("Third try", users.work("third try", { fails: failing(2) }));
	test("Never", users.work("never", { fails: () => true }));
	test("Always", users.work("always"));
});
