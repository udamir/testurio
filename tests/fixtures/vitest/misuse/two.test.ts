import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "../lib";

describe("Shop", () => {
	const s = service("users");
	scenarioTest({ name: "Users", components: s.components });
	scenarioTest({ name: "Orders", components: s.components });
});
