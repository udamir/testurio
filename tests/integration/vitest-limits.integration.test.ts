/**
 * Only the limits of testurio count with @testurio/vitest: their errors tell what a test waited for.
 */

import { expect, it } from "vitest";
import { runVitest } from "../helpers/run-vitest";

it("T-39: `timeout` of the scenario counts, and those of Vitest do not", { timeout: 60_000 }, async () => {
	const run = await runVitest(["limits.test.ts", "--testTimeout=100", "--hookTimeout=100"]);

	expect(run.exitCode).toBe(1);
	expect(run.named("passed")).toEqual(["No limit > Longer than the limits of Vitest"]);
	const [error] = run.tests.get("Limit of the scenario > Too slow")?.errors ?? [];
	expect(error).toMatch(/^TimeoutError: Test case "Too slow" did not finish within 200 ms\. It was in onResponse/);
	expect(error).toContain('Waiting for: the function given to mockResponse() of step 2 onRequest("work")');
	expect(run.only("stop")).toEqual(["stop limited", "stop free"]);
});

it("T-113: a warning fails its test only with `failOnWarnings`", { timeout: 60_000 }, async () => {
	const run = await runVitest(["warnings.test.ts"]);

	expect(run.named("passed")).toEqual(["Default > Unused mock"]);
	expect(run.named("failed")).toEqual(["Strict > Unused mock"]);
	expect(run.tests.get("Strict > Unused mock")?.errors[0]).toMatch(/onRequest\("work"\).* was never called/);
});
