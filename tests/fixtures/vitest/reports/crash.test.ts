/** The process ends while a test runs, or while a scenario stops */

import { scenarioTest } from "@testurio/vitest";
import { afterAll, describe } from "vitest";
import { service } from "../lib";

const { CRASH } = process.env;

const crash = async () => {
	// Vitest sends what has happened before
	await new Promise((resolve) => setTimeout(resolve, 300));
	process.kill(process.pid, "SIGKILL");
	await new Promise(() => {});
};

describe("Before", () => {
	const s = service("before");
	const test = scenarioTest({ components: s.components });
	test("Passes", s.work("before"));
});

describe("Crash", () => {
	const s = service("crash");
	const test = scenarioTest({ components: s.components });
	if (CRASH === "hook") afterAll(crash);
	test("First", s.work("first"));
	test("Second", s.work("second", { during: CRASH === "test" ? crash : undefined }));
});

describe("Later", () => {
	const s = service("later");
	const test = scenarioTest({ components: s.components });
	test("Waits", s.work("waits"));
});

describe.skip("Skipped", () => {
	const s = service("skipped");
	const test = scenarioTest({ components: s.components });
	test("Never", s.work("never"));
});
