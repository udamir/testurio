/** Each way in which a scenario can fail. Its name tells what fails. */

import { scenarioTest } from "@testurio/vitest";
import type { TestCaseBuilder } from "testurio";
import { describe } from "vitest";
import { service } from "../lib";

const fails = (text: string) => () => {
	throw new Error(text);
};

type Service = ReturnType<typeof service>;

/** A mock that nobody asks */
const unused =
	({ server }: Service) =>
	(test: TestCaseBuilder) =>
		test
			.use(server)
			.onRequest("work", { method: "POST", path: "/work", matcher: ({ body }) => body.label === "nobody" })
			.mockResponse(({ body }) => ({ code: 200, body }));

describe("Step of stop()", () => {
	const s = service("stop step");
	const test = scenarioTest({ components: s.components, stop: s.work("clean", { fails: () => true }) });
	test("Passes", s.work("one"));
});

describe("Stop of a component", () => {
	const s = service("component", { stopError: "still in use, password=s3cret" });
	const test = scenarioTest({ components: s.components });
	test("Passes", s.work("one"));
	test("Passes too", s.work("two"));
});

describe("Stop of a kept component", () => {
	const kept = service("kept", { lifetime: "file" });
	const own = service("own", { stopError: "own is in use" });
	const test = scenarioTest({ components: [...kept.components, ...own.components] });
	test("Passes", kept.work("one"));
});

describe("Test and stop", () => {
	const s = service("both", { stopError: "in use as well" });
	const test = scenarioTest({ components: s.components });
	test("Fails", s.work("one", { fails: () => true }));
});

describe("Test only", () => {
	const s = service("test");
	const test = scenarioTest({ components: s.components });
	test("Fails", s.work("one", { fails: () => true }));
});

describe("init()", () => {
	const s = service("init");
	const test = scenarioTest({ components: s.components, init: fails("no data") });
	test("Does not run", s.work("one"));
	test("Does not run either", s.work("two"));
});

describe("init() and stop", () => {
	const s = service("init and stop", { stopError: "in use after init()" });
	const test = scenarioTest({ components: s.components, init: s.work("prepare", { fails: () => true }) });
	test("Does not run", s.work("one"));
});

describe("Warning of the scenario", () => {
	const s = service("scenario");
	const test = scenarioTest({ components: s.components, init: unused(s), failOnWarnings: true });
	test("Passes", s.work("one"));
});

describe("Warning of a test", () => {
	const s = service("warned");
	const test = scenarioTest({ components: s.components, failOnWarnings: true });
	test("Is warned", unused(s));
});

describe("before() and after()", () => {
	const s = service("hooks");
	const test = scenarioTest({ components: s.components });
	test("Before", s.work("one")).before(s.work("before", { fails: () => true }));
	test("After", s.work("two")).after(s.work("after", { fails: () => true }));
});
