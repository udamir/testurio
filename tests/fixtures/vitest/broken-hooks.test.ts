/** Hooks of the user that fail beside a scenario. HOOK_FILE=1: one in the file as well */

import { scenarioTest, scenarioTests } from "@testurio/vitest";
import { scenario, testCase } from "testurio";
import { afterAll, afterEach, aroundAll, beforeAll, beforeEach, describe } from "vitest";
import { record, service } from "./lib";

const fails = (text: string) => () => {
	throw new Error(text);
};

if (process.env.HOOK_FILE) afterAll(fails("file is broken"));

const hooks: Array<[name: string, add: () => void]> = [
	["beforeAll", () => beforeAll(fails("beforeAll is broken"))],
	["afterAll", () => afterAll(fails("afterAll is broken"))],
	["beforeEach", () => beforeEach(fails("beforeEach is broken"))],
	["afterEach", () => afterEach(fails("afterEach is broken"))],
	["cleanup", () => beforeAll(() => fails("cleanup is broken"))],
	["slow", () => afterAll(() => new Promise(() => {}), 50)],
	[
		"aroundAll",
		() =>
			aroundAll(async (runSuite) => {
				await runSuite();
				throw new Error("aroundAll is broken");
			}),
	],
	[
		"both",
		() => {
			beforeAll(fails("beforeAll is broken"));
			afterAll(fails("afterAll is broken"));
		},
	],
];

describe.each(hooks)("%s", (name, add) => {
	describe("after", () => {
		const s = service(`${name}-after`, { stopError: "still in use" });
		const test = scenarioTest({ components: s.components });
		add();
		test("Works", s.work("one"));
	});
	describe("before", () => {
		add();
		const s = service(`${name}-before`);
		const test = scenarioTest({ components: s.components });
		test("Works", s.work("one"));
	});
});

describe("list", () => {
	const s = service("list");
	scenarioTests(scenario({ name: "List", components: s.components }), [testCase("Works", s.work("one"))]);
	afterAll(fails("afterAll is broken"));
});

describe("no start", () => {
	const s = service("no start");
	s.server.start = () => Promise.reject(new Error("port is busy"));
	const test = scenarioTest({ components: s.components });
	afterAll(fails("afterAll is broken"));
	test("Works", s.work("one"));
});

describe("order", () => {
	const s = service("order");
	const note = (text: string) => afterAll(() => record(`order ${text}`));
	note("last");
	const test = scenarioTest({ components: s.components });
	note("first");
	test("Works", s.work("one"));
});
