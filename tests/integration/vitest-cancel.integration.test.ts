/**
 * A cancelled run cleans up: the running step ends at once, after() and stop() run, and the components stop.
 */

import { expect, it } from "vitest";
import { runScript } from "../helpers/run-vitest";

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
