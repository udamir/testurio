/** Test cases that run at the same time, also with those of the other file */

import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "../lib";
import { pause } from "./pause";

const NAMES = ["Log in", "Log out"];

describe("Users", () => {
	const s = service("users");
	const test = scenarioTest({ components: s.components, concurrent: true });
	for (const name of NAMES) test(name, s.work(name, { during: pause(Number(process.env.PAUSE ?? 1200)) }));
});
