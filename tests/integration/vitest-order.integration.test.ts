/**
 * The order of test cases and scenarios with @testurio/vitest. Mocks that wait for each other prove what runs at the
 * same time: such a test ends only when all of them are called.
 */

import { describe, expect, it } from "vitest";
import { runVitest, type VitestRun } from "../helpers/run-vitest";

const inTurn = (...labels: string[]) => labels.flatMap((label) => [`begin ${label}`, `end ${label}`]);
/** The events of these mocks */
const of = ({ events }: VitestRun, labels: string) =>
	events.filter((event) => /^(begin|end) (.)$/.test(event) && labels.includes(event.at(-1) ?? ""));

describe("Order", { timeout: 60_000 }, () => {
	it("T-17: one after another by default, `concurrent` runs test cases and groups together", async () => {
		const run = await runVitest(["order.test.ts"]);

		expect(run.exitCode).toBe(0);
		expect(run.named("passed")).toHaveLength(10);
		expect(of(run, "abe")).toEqual(inTurn("a", "b", "e"));
		// The parallel group has its place in the sequence
		const batch = of(run, "abcde").slice(4, 8);
		expect(batch.slice(0, 2).sort()).toEqual(["begin c", "begin d"]);
		expect(batch.slice(2).sort()).toEqual(["end c", "end d"]);
		// Groups run side by side, their members in turn
		expect(of(run, "gh")).toEqual(inTurn("g", "h"));
		expect(of(run, "ij")).toEqual(inTurn("i", "j"));
		expect(of(run, "fgi").slice(0, 3).sort()).toEqual(["begin f", "begin g", "begin i"]);
	});

	it("T-18: describe.concurrent() runs scenarios together, not their test cases", async () => {
		const run = await runVitest(["parallel.test.ts"]);

		expect(run.exitCode).toBe(0);
		for (const name of ["Users", "Orders"]) {
			expect(run.events.filter((event) => event.includes(`${name} `))).toEqual(inTurn(`${name} one`, `${name} two`));
		}
	});

	it("T-19: settings of Vitest change nothing inside of a scenario", async () => {
		const runs = await Promise.all([
			runVitest(["sequence.test.ts", "--sequence.concurrent"]),
			runVitest(["sequence.test.ts", "--sequence.concurrent", "--maxConcurrency=1"]),
			runVitest(["sequence.test.ts", "--maxConcurrency=1"]),
		]);
		for (const run of runs) {
			expect(run.exitCode).toBe(0);
			expect(run.events).toEqual(["start users", ...inTurn("a", "b", "c", "d", "e"), "stop users"]);
		}
	});

	it("T-20: tests that cannot run together say why", async () => {
		const run = await runVitest(["conflict.test.ts"]);

		expect(run.exitCode).toBe(1);
		expect(run.tests.get("Same route > two")?.errors[0]).toContain(
			'Test cases "one" and "two" run in parallel and both handle request "work" on Server "route server".'
		);
		const names = ["Left > uses it", "Right > uses it"];
		const [loser] = names.filter((name) => run.tests.get(name)?.status === "failed");
		expect(run.named("passed")).toEqual(names.filter((name) => name !== loser));
		expect(run.tests.get(loser)?.errors[0]).toMatch(/Server "shared server" of scenario "\w+" is in use by scenario/);
	});

	it.each([[[]], [["--sequence.concurrent"]]])("T-84: a plain describe() only groups, options %j", async (options) => {
		const run = await runVitest(["plain.test.ts", ...options]);

		expect(run.exitCode).toBe(0);
		expect(run.named("passed")).toHaveLength(10);
		expect(of(run, "abcdef")).toEqual(inTurn("a", "b", "c", "d", "e", "f"));
		// The four wait for each other, and stand in three describe()
		expect(of(run, "ghik").slice(0, 4).sort()).toEqual(["begin g", "begin h", "begin i", "begin k"]);
		const scenarios = ["start sequence", "start together", "stop sequence", "stop together"];
		expect(run.only("start", "stop").sort()).toEqual(scenarios);
		expect(run.events).toContain("own hook");
	});

	it.each([
		["^Sequence > One > Inner > b$", ["Sequence > One > Inner > b"]],
		["^Sequence > Two", ["Sequence > Two > c", "Sequence > Two > Flow > d", "Sequence > Two > Flow > e"]],
	])("T-84: runs %s by name", async (pattern, names) => {
		const run = await runVitest(["plain.test.ts", "-t", pattern]);
		expect(run.exitCode).toBe(0);
		expect(run.named("passed")).toEqual(names);
		expect(run.only("start", "stop")).toEqual(["start sequence", "stop sequence"]);
	});
});
