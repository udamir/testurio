import { scenarioTests } from "@testurio/vitest";
import { scenario, testCase } from "testurio";
import { describe } from "vitest";
import { search, shop } from "../cases";
import { service } from "../lib";

const s = service("users");
const getUser = testCase("Get user", s.work("get"));
const createUser = testCase("Create user", s.work("create"));

describe("Users", () => {
	scenarioTests(scenario({ name: "Users", components: s.components }), [[getUser, createUser]]);
});
describe("Again", () => {
	scenarioTests(scenario({ name: "Again", components: s.components }), [getUser]);
});
describe("Of another file", () => {
	scenarioTests(scenario({ name: "Shop", components: shop.components }), [search]);
});
