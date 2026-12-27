/** The process of this file is killed from outside, as the system does it when there is no memory left */

import { scenarioTest } from "@testurio/vitest";
import { describe } from "vitest";
import { service } from "../lib";
import { pause } from "./pause";

const die = async () => {
	await pause(700)();
	process.kill(process.pid, "SIGKILL");
	await pause(60_000)();
};

describe("Killed", () => {
	const s = service("killed");
	if (process.env.DIE_AT_START) s.server.start = die;
	const test = scenarioTest({ components: s.components, concurrent: true });
	test("Get user", s.work("get", { during: die }));
	test("Create user", s.work("create", { during: die }));
});
