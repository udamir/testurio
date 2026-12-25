/**
 * The steps of testCase().after() are the clean-up of a test case, so they also run after a failure.
 */

import { DataSource, TestScenario, testCase } from "testurio";
import { describe, expect, it } from "vitest";
import { createFakeAdapter } from "../mocks/fakeDSAdapter";

function fail(message: string): Promise<void> {
	return Promise.reject(new Error(message));
}

describe("after() steps", () => {
	it("run when a step failed, and the first error stays the error of the test case", async () => {
		const log: string[] = [];
		const store = new DataSource("store", { adapter: createFakeAdapter() });
		const scenario = new TestScenario({ name: "Clean-up", components: [store] });

		const result = await scenario.run(
			testCase("a step fails", (test) => {
				const db = test.use(store);
				db.exec("fails", () => fail("the reason"));
				db.exec("skipped", async () => log.push("skipped"));
			}).after((test) => {
				const db = test.use(store);
				db.exec("clean-up that fails", () => fail("clean-up"));
				db.exec("clean-up", async () => log.push("cleaned"));
			})
		);

		expect(log).toEqual(["cleaned"]);
		expect(result.testCases[0].error?.split("\n")[0]).toBe("the reason");
		expect(result.testCases[0].steps.map(({ status }) => status)).toEqual(["broken", "skipped", "broken", "passed"]);
	});
});
