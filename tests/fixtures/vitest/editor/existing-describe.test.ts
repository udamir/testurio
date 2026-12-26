import { scenarioTests } from "@testurio/vitest";
import { scenario, testCase } from "testurio";
import { describe } from "vitest";
import { service } from "../lib";

describe("Users", () => {
	const s = service("users");
	const getUser = testCase("Get user", s.work("get"));
	const createUser = testCase("Create user", s.work("create"));

	scenarioTests(scenario({ name: "Users", components: s.components }), [getUser, createUser]);
});
