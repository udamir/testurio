/**
 * A test file of another kind that a plugin of Vite turns into a call of scenarioTests().
 */

import { expect, it } from "vitest";
import { runReported } from "../helpers/reported";
import { runVitest } from "../helpers/run-vitest";

it("T-58: is listed, runs, and is in the report of testurio", { timeout: 60_000 }, async () => {
	const config = "file-types.config.ts";
	const list = await runVitest(["list"], { config });
	expect(list.output).toContain("reports/users.scenario.yaml > Get user");
	expect(list.output).toContain("reports/users.scenario.yaml > Create user");
	expect(list.events).toEqual([]);

	const run = await runReported([], { config });
	expect(run.exitCode).toBe(0);
	expect(run.named("passed")).toEqual(["Get user", "Create user"]);
	expect(run.story("Users of a file")).toEqual([
		"onStart Users of a file",
		"onTestCaseStart Get user",
		"onTestCaseComplete Get user passed",
		"onTestCaseStart Create user",
		"onTestCaseComplete Create user passed",
		"onComplete Users of a file",
	]);
});
