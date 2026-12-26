/**
 * test.describe() with `stopOnFailure`: what a failed member, a filter and a retry do to the others.
 */

import { describe, expect, it } from "vitest";
import { runVitest } from "../helpers/run-vitest";

const flow = (args: string[] = [], FAIL = "") => runVitest(["flow.test.ts", ...args], { env: { FAIL } });
const MEMBERS = ["Log in", "Order", "Pay"];

describe("Flow", { timeout: 60_000 }, () => {
	it.each([0, 1, 2])("T-21: member %i fails", async (index) => {
		const run = await flow([], `${MEMBERS[index]}:9`);

		expect(run.exitCode).toBe(1);
		expect(run.named("failed")).toEqual([`Shop > Checkout > ${MEMBERS[index]}`]);
		const later = MEMBERS.slice(index + 1);
		expect(run.named("skipped")).toEqual(later.map((name) => `Shop > Checkout > ${name}`));
		for (const name of later) expect(run.events).not.toContain(`begin ${name}`);
		if (later.length > 0) expect(run.output).toContain(`["${MEMBERS[index]}" failed]`);
		expect(run.events).toContain("begin After");
	});

	it("T-21: without `stopOnFailure` the later ones run", async () => {
		const run = await flow([], "One:9");
		expect(run.named("failed")).toEqual(["Shop > Free > One"]);
		expect(run.named("passed")).toContain("Shop > Free > Two");
	});

	const HOOKS = {
		beforeEach: "before",
		afterEach: "after",
		onTestFinished: "finished",
		aroundEach: "around",
		"expect.soft": "soft",
	};

	it.each(
		Object.entries(HOOKS)
	)("T-111: a member that only Vitest fails, by %s, ends the flow", async (hook, label) => {
		const run = await runVitest(["flow-hooks.test.ts", "-t", `${hook} `]);

		expect(run.exitCode).toBe(1);
		expect(run.named("failed")).toEqual([`${hook} > Checkout > A`]);
		expect(run.output.match(/\["A" failed\]/g)).toHaveLength(2);
		// Nothing of it runs hidden in a later one
		expect(run.only("begin")).toEqual(hook === "beforeEach" ? [] : [`begin ${label} A`]);
	});

	it.each(Object.entries(HOOKS))("T-111: its retry passes, and the later ones run: %s", async (hook, label) => {
		const run = await runVitest(["flow-hooks.test.ts", "--retry=1", "-t", `${hook} `]);

		expect(run.exitCode).toBe(0);
		expect(run.named("passed")).toEqual(["A", "B", "C"].map((name) => `${hook} > Checkout > ${name}`));
		const tries = hook === "beforeEach" ? ["A", "B", "C"] : ["A", "A", "B", "C"];
		expect(run.only("begin")).toEqual(tries.map((name) => `begin ${label} ${name}`));
	});

	it("T-111: expect.soft() in a member that runs before the selected one", async () => {
		const args = ["flow-hooks.test.ts", "-t", "expect.soft > Checkout > B"];
		const run = await runVitest(args);
		expect(run.exitCode).toBe(1);
		expect(run.only("begin")).toEqual(["begin soft A"]);
		expect(run.output).toContain('Error: "A", which runs before "B" in "Checkout", failed: an expect.soft() of Vitest');

		const retried = await runVitest([...args, "--retry=1"]);
		expect(retried.exitCode).toBe(0);
		expect(retried.only("begin")).toEqual(["begin soft A", "begin soft A", "begin soft B"]);
	});

	it("T-111: a member that a hook skips does not run hidden in the next one", async () => {
		const run = await runVitest(["flow-hooks.test.ts", "-t", "skip "]);
		expect(run.exitCode).toBe(0);
		expect(run.named("passed")).toEqual(["skip > Checkout > B"]);
		expect(run.only("begin")).toEqual(["begin skip B"]);
	});

	it("T-22: a retry of the failed member runs, and then the later ones", async () => {
		const run = await flow(["--retry=1"], "Order:1");
		expect(run.exitCode).toBe(0);
		expect(run.named("skipped")).toEqual([]);
		expect(run.events.filter((event) => event === "begin Order")).toHaveLength(2);
		expect(run.events).toContain("begin Pay");
	});

	it("T-23: a filter for the last member runs the earlier ones first", async () => {
		const run = await flow(["-t", "Checkout > Pay"]);
		expect(run.exitCode).toBe(0);
		expect(run.named("passed")).toEqual(["Shop > Checkout > Pay"]);
		expect(run.only("begin")).toEqual(["begin Log in", "begin Order", "begin Pay", "begin cleanup"]);
	});

	it("T-23, T-25: only() of the last member, and of the flow", async () => {
		const run = await runVitest(["flow-marked.test.ts"]);
		expect(run.exitCode).toBe(0);
		expect(run.named("passed")).toEqual([
			"Only the last > Checkout > Pay",
			"Only the flow > Checkout > Log in",
			"Only the flow > Checkout > Pay",
		]);
		expect(run.only("begin")).toEqual([
			...["begin last log in", "begin last order", "begin last pay"],
			...["begin flow log in", "begin flow pay"],
		]);
	});

	it("T-24: an earlier member that fails is named", async () => {
		const run = await flow(["-t", "Checkout > Pay"], "Order:9");
		expect(run.exitCode).toBe(1);
		expect(run.tests.get("Shop > Checkout > Pay")?.errors[0]).toMatch(
			/^AssertionFailedError: "Order", which runs before "Pay" in "Checkout", failed: Assertion failed: Order is done/
		);
		expect(run.events).not.toContain("begin Pay");
	});

	it("T-24: a retry runs the earlier member again that has failed, not those that have passed", async () => {
		const run = await flow(["-t", "Checkout > Pay", "--retry=1"], "Order:1");
		expect(run.exitCode).toBe(0);
		expect(run.only("begin")).toEqual([
			...["begin Log in", "begin Order", "begin Order", "begin Pay"],
			"begin cleanup",
		]);
	});

	it("T-25: a member with skip() does not run, and the others do not wait for it", async () => {
		const run = await runVitest(["flow-marks.test.ts", "-t", "Skipped member"]);
		expect(run.exitCode).toBe(0);
		expect(run.named("passed")).toEqual(["Skipped member > Checkout > Pay"]);
		expect(run.only("begin")).toEqual(["begin skipped pay"]);
	});

	it("T-27: a member that cannot be declared counts as failed", async () => {
		const run = await runVitest(["flow-marks.test.ts", "-t", "Not declared"]);
		expect(run.exitCode).toBe(1);
		expect(run.named("failed")).toEqual(["Not declared > Checkout > Log in"]);
		expect(run.output).toContain('["Log in" failed]');
		expect(run.events).not.toContain("begin undeclared pay");
	});

	it("T-26: keeps its order when the tests are shuffled", async () => {
		const runs = await Promise.all(
			Array.from({ length: 10 }, (_, seed) =>
				runVitest(["shuffle.test.ts", "--sequence.shuffle.tests", `--sequence.seed=${seed + 1}`])
			)
		);
		const orders = new Set<string>();
		for (const run of runs) {
			expect(run.exitCode).toBe(0);
			const labels = run.only("begin").map((event) => event.slice("begin ".length));
			expect(labels.filter((label) => /\d/.test(label))).toEqual(["1", "2", "3", "4"]);
			orders.add(labels.filter((label) => /[a-d]/.test(label)).join());
		}
		expect(orders.size).toBeGreaterThan(1);
	});

	it("T-28: --bail skips the rest and stops the scenario", async () => {
		const run = await flow(["--bail=1"], "Log in:9");
		expect(run.exitCode).toBe(1);
		expect(run.named("passed")).toEqual(["Shop > Before"]);
		expect(run.only("begin")).toEqual(["begin Before", "begin Log in", "begin cleanup"]);
		expect(run.events.at(-1)).toBe("stop shop");
	});
});
