import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "../lib";

const users = service("users");
const config = { components: users.components };

describe("Users", () => {
	const test = scenarioTest(config);
	test("Get user", users.work("get"));
});
