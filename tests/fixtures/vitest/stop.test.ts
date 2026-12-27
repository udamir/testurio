import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "./lib";

describe("Step of stop()", () => {
	const users = service("users");
	const test = scenarioTest({ components: users.components, stop: users.work("cleanup", { fails: () => true }) });
	test("Get user", users.work("get user"));
});

describe("Component", () => {
	const orders = service("orders", { stopError: "the port stays open" });
	const test = scenarioTest({ components: orders.components });
	test("Create order", orders.work("create order"));
});
