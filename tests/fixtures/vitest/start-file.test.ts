import { scenarioTest } from "@testurio/vitest";
import { service } from "./lib";

const users = service("users");
const test = scenarioTest({
	components: users.components,
	init: () => {
		throw new Error("no data");
	},
});
test("Get user", users.work("get user"));
