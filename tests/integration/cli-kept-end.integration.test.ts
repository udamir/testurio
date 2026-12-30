/**
 * The end of `testurio run`: components with `lifetime: "run"` stop before the teardown of globalSetup, because they may
 * need its servers. For Ctrl+C see tests/terminal/interrupt.test.ts.
 */

import { describe, expect, it } from "vitest";
import { runVitest } from "../helpers/run-vitest";

const run = (env: Record<string, string>, ...more: string[]) =>
	runVitest(["setup-server/data", ...more], { config: "setup-server/data.config.ts", command: true, env });

const ORDER = ["step", "stopping", "data removed", "teardown"];

describe("kept components stop before the teardown of globalSetup", { timeout: 90_000 }, () => {
	it.each(["0", "50", "200"])("the stop takes %s ms", async (SLOW) => {
		const { events, exitCode, output } = await run({ SLOW });
		expect(events).toEqual(ORDER);
		expect(exitCode, output).toBe(0);
	});

	it.each(["forks", "threads"])("with --pool %s", async (pool) => {
		const { events, exitCode, output } = await run({ SLOW: "200" }, "--", "--pool", pool);
		expect(events).toEqual(ORDER);
		expect(exitCode, output).toBe(0);
	});

	it("a stop that never ends: the teardown runs after teardownTimeout, and the run fails", async () => {
		const { events, exitCode, output } = await run({ SLOW: "forever", LIMIT: "1000" });
		expect(events).toEqual(["step", "stopping", "teardown"]);
		expect(exitCode).toBe(1);
		expect(output.match(/DataSource "db" did not stop/g)).toHaveLength(1);
	});
});
