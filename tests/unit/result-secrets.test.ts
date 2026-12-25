/**
 * Texts of errors never show secrets in a result, whoever threw them and wherever they are printed.
 */

import { DataSource, JsonReporter, type TestCaseBuilder, TestScenario, testCase } from "testurio";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeAdapter } from "../mocks/fakeDSAdapter";

const SECRET = "hunter2";

afterEach(() => vi.restoreAllMocks());

function fail(): never {
	throw new Error(`login failed for postgres://admin:${SECRET}@db/app`, {
		cause: new Error(`password=${SECRET}`, { cause: new Error(`Authorization: Bearer ${SECRET}`) }),
	});
}

type Build = (test: TestCaseBuilder, store: DataSource<ReturnType<typeof createFakeAdapter>>) => void;

async function run(build: Build, init?: Build) {
	const store = new DataSource("db", { adapter: createFakeAdapter() });
	const scenario = new TestScenario({ name: "secrets", components: [store] });
	if (init) scenario.init((test) => init(test, store));
	const printed: string[] = [];
	vi.spyOn(console, "log").mockImplementation((...args) => void printed.push(args.join(" ")));
	scenario.addReporter(new JsonReporter());
	const result = await scenario.run(testCase("case", (test) => build(test, store)));
	return { result, printed: printed.join("\n") };
}

const passes: Build = (test, store) => void test.use(store).exec("ok", async () => "ok");

const cases: Array<[string, Build, Build?]> = [
	["exec()", (test, store) => void test.use(store).exec("fails", fail)],
	[
		"assert()",
		(test, store) =>
			void test
				.use(store)
				.exec("ok", async () => "ok")
				.assert("checks", fail),
	],
	["a step of init()", passes, (test, store) => void test.use(store).exec("fails", fail)],
];

describe("secrets in results", () => {
	it.each(cases)("hides them when %s throws", async (_, build, init) => {
		const { result, printed } = await run(build, init);

		expect(result.passed).toBe(false);
		expect(result.testCases[0].error).toContain("login failed for postgres://admin:***@db/app");
		expect(printed).toContain("login failed");
		for (const text of [
			printed,
			result.error,
			result.stackTrace,
			result.testCases[0].error,
			result.testCases[0].stackTrace,
		])
			expect(text ?? "").not.toContain(SECRET);
	});
});
