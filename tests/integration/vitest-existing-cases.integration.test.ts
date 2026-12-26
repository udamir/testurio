/**
 * scenarioTests(): scenarios and test cases that were written for scenario.run().
 */

import { describe, expect, it } from "vitest";
import { runVitest } from "../helpers/run-vitest";

const names = (list: string, cases: string[]) => cases.map((name) => `${list} > ${name}`);

describe("scenarioTests", { timeout: 60_000 }, () => {
	it("T-29, T-30: runs test cases of another file, with init(), stop() and the reporter of the scenario", async () => {
		const run = await runVitest(["existing.test.ts"]);

		expect(run.exitCode).toBe(0);
		expect(run.named("passed")).toEqual([
			// The same test case twice has one entry in this map
			...names("Flat", ["Log in", "Order"]),
			"runs again",
			...names("Lists > Log in -> Order -> Pay", ["Log in", "Order", "Pay"]),
			"Lists > Search",
		]);
		const flat = run.events.slice(0, run.events.indexOf("report end 3") + 1);
		expect(flat).toEqual([
			...["report start Flat scenario", "init", "start shop"],
			...["begin Log in", "end Log in", "report Log in passed"],
			...["begin Order", "end Order", "report Order passed", "begin Order", "end Order", "report Order passed"],
			...["cleanup", "stop shop", "report end 3"],
		]);
		// scenario.run() of the same scenario in an ordinary test
		expect(run.events).toContain("report end 1");
	});

	it("T-29: `stopOnFailure` skips the later test cases of a list", async () => {
		const run = await runVitest(["existing.test.ts"], { env: { FAIL: "Log in" } });
		expect(run.named("failed")).toEqual(["Flat > Log in", "Lists > Log in -> Order -> Pay > Log in"]);
		expect(run.named("skipped")).toEqual(names("Lists > Log in -> Order -> Pay", ["Order", "Pay"]));
		expect(run.named("passed")).toEqual(expect.arrayContaining(["Flat > Order", "Lists > Search"]));
	});

	it("T-29: lists run at the same time with `concurrent`, their test cases in turn", async () => {
		const run = await runVitest(["existing-groups.test.ts"]);
		expect(run.named("failed")).toEqual(["Groups > one -> two -> three > two"]);
		expect(run.named("skipped")).toEqual(["Groups > one -> two -> three > three"]);
		expect(run.only("begin").slice(0, 2).sort()).toEqual(["begin four", "begin one"]);
		expect(run.events.indexOf("begin five")).toBeGreaterThan(run.events.indexOf("end four"));
	});

	it("T-29: an empty list is the error of Vitest", async () => {
		const run = await runVitest(["misuse/empty-list.test.ts"]);
		expect(run.exitCode).toBe(1);
		expect(run.output).toContain("No test found in suite Shop");
	});
});
