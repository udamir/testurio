/** The same names as in the other file, at the same time */

import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "../lib";
import { pause } from "./pause";

describe("Users of the shop", () => {
	const s = service("users");
	const test = scenarioTest({ components: s.components });
	test("Get user", s.work("get", { during: pause(Number(process.env.PAUSE ?? 1200)) }));
});
