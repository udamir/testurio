/**
 * A cancelled run cleans up: the running step ends at once, after() and stop() run, and the components stop.
 */

import { describe, expect, it } from "vitest";
import { OWN_REPORTER, runScript, runVitest } from "../helpers/run-vitest";

it("T-06, T-28: a cancel ends the step and cleans up", { timeout: 60_000 }, async () => {
	const { output, events } = await runScript("cancel-run.mts");

	expect(events).toEqual(["start users", "begin hangs", "begin after", "end after", "cleanup", "stop users"]);
	expect(output).toContain("↓ cancel.test.ts > Users > Later");
	expect(output).not.toContain("did not finish");
	// The limits of the scenario are much longer
	const [, value, unit] = /Duration\s+([\d.]+)(m?s)/.exec(output) ?? [];
	expect(Number(value) * (unit === "s" ? 1000 : 1)).toBeLessThan(4000);
});

it("the script ends when the event for which it waits does not come", { timeout: 60_000 }, async () => {
	const { events } = await runScript("cancel-run.mts", { RECORD: "/not/there/events.jsonl" });
	expect(events).toEqual([]);
});

describe("a check still runs when all steps are done", { timeout: 60_000 }, () => {
	const FILE = "interrupt/handler.test.ts";
	const DONE = ["steps are done", "after", "in the check"];
	const CLEANUP = ["cleanup", "dispose"];
	const own = (events: string[]) => events.filter((event) => !/^(on[A-Z]|artifacts)/.test(event));
	/** What the process with the tests sends to the reporters. After a cancel Vitest itself shows only "skipped" */
	const results = (events: string[]) => events.join("\n").match(/(?<=1 result )\w+ (Says hello|Later)/g);

	it.runIf(process.platform !== "win32")("a signal to `testurio run`: the test case is broken", async () => {
		const args = [FILE, "--", `--reporter=${OWN_REPORTER}`, "--reporter=verbose"];
		const run = await runVitest(args, { command: true, env: { CANCEL: "1" } });

		expect(run.exitCode).toBe(130);
		expect(own(run.events)).toEqual([...DONE, ...CLEANUP]);
		expect(results(run.events)).toEqual(["broken Says hello"]);
		expect(run.output).toMatch(/Says hello .*\[The test run was aborted by the user\.\]/);
	});

	it("a cancel of Vitest, as by a key in its watch mode: the test case is broken", async () => {
		const { events } = await runScript("cancel-run.mts", { FILE, EVENT: "in the check", REPORTER: OWN_REPORTER });

		expect(own(events)).toEqual([...DONE, ...CLEANUP]);
		expect(results(events)).toEqual(["broken Says hello"]);
	});

	it("no cancel, also not by the limit of Vitest: it waits one second and passes", async () => {
		const run = await runVitest([FILE, "--testTimeout=300"], { reporter: OWN_REPORTER });

		expect(run.named("passed")).toEqual(["Users > Says hello", "Users > Later"]);
		expect(own(run.events)).toEqual([...DONE, "later", ...CLEANUP]);
		expect(results(run.events)).toEqual(["passed Says hello", "passed Later"]);
	});
});
