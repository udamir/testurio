import { scenarioTest } from "@testurio/vitest";
import { describe, expect, it } from "vitest";
import { record, service } from "./lib";

const top = service("top");
const topTest = scenarioTest({
	components: top.components,
	init: () => record("init top"),
	stop: () => record("cleanup top"),
});

topTest("At the top", top.work("at the top"));

it("plain", () => expect(1).toBe(1));

describe("Users", () => {
	const users = service("users");
	const test = scenarioTest({ components: users.components });

	test("Get user", users.work("get user")).tags("smoke").severity("critical");
	test("Create user", users.work("create user"), { epic: "Users" });
});

describe("Orders", () => {
	const orders = service("orders");
	const test = scenarioTest({ components: orders.components });

	test.skip("Not ready", orders.work("not ready"));
	test("Create order", orders.work("create order"));
});
