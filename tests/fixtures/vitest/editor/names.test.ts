import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "../lib";

const top = service("top");
const test = scenarioTest({
	name: "Everything",
	components: top.components,
	init: top.work("init"),
	stop: (t) => {
		top.work("cleanup")(t);
	},
});

test("At the top (of all) [1] costs $5", top.work("top"));

describe("Users", () => {
	const users = service("users");
	const test = scenarioTest({ components: users.components });

	test("Get user", users.work("get"));
	test("Get user's name", users.work("get name")).tags("smoke", "users").severity("critical").feature("Names");
	test('Get "raw" user', users.work("get raw"));
	test("Get", users.work("only get"), { tags: ["smoke"] });
	test.skip("Not ready", users.work("not ready"));

	test.describe("Checkout (card)", { stopOnFailure: true }, () => {
		test("Log in", users.work("log in"));
		test("Order", users.work("order"));
		test("Pay", users.work("pay"));
	});

	test.describe("Batch", { concurrent: true }, () => {
		test("One", users.work("one"));
		test("Two", users.work("two"));
	});

	test.describe("Plain group", () => {
		test("Three", users.work("three"));
	});

	describe("Details", () => {
		test("Address", users.work("address"));
	});
});
