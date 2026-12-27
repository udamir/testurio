import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "./lib";

describe("Users", () => {
	const users = service("users");
	const test = scenarioTest({ components: users.components });
	test("Get user", users.work("get user"));
	// biome-ignore lint/suspicious/noFocusedTests: the subject of the test
	test.only("Create user", users.work("create user"));
});

describe("Orders", () => {
	const orders = service("orders");
	const test = scenarioTest({ components: orders.components });
	test("Create order", orders.work("create order"));
});
