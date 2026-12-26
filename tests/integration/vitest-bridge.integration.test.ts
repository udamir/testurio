/**
 * What the tests send to the main process.
 */

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { type ReportedRun, runReported } from "../helpers/reported";
import { TEMP } from "../helpers/run-vitest";

const STEPS = ["Request work", "Handle request work", "Handle response for work"];

describe("Messages to the main process", { timeout: 60_000 }, () => {
	describe("equal names, tries and files at the same time", () => {
		let run: ReportedRun;
		beforeAll(async () => {
			run = await runReported(["reports/equal-names", "--retry=1"], { env: { STEPS: "1", NEEDS_PAYLOADS: "1" } });
		}, 60_000);

		it("T-46: each step arrives at the right test and try, before the result", () => {
			expect(run.exitCode).toBe(0);
			expect(run.of("artifacts")).toHaveLength(12);
			for (const { test, artifacts } of run.of("artifacts")) {
				const tries = test.includes("Second") ? [1, 2] : [1];
				for (const attempt of tries) {
					const own = artifacts.filter((line) => line.startsWith(`${attempt} `));
					const name = test.includes("Twice") ? "Order" : "Get user";
					const status = attempt < tries.length ? "failed" : "passed";
					expect(own.at(-1)).toBe(`${attempt} result ${status} ${name} payloads 3`);
					// The last step runs longer than the time between two messages
					expect(own.slice(0, -1)).toEqual(
						STEPS.map((step, index) => `${attempt} step ${index + 1} ${step} ${index === 2 ? "runs" : "passed"}`)
					);
				}
				expect(artifacts).toHaveLength(tries.length * 4);
			}
		});

		it("T-46: the reporters get each test once, under its own scenario", () => {
			const labels = new Map(
				run.of("onTestCaseComplete").map(({ id, scenario }) => {
					const own = run.of("onStepComplete").filter((step) => step.id === id);
					expect(own.map(({ description, status }) => `${description} ${status}`)).toEqual(
						STEPS.map((step) => `${step} passed`)
					);
					return [id, `${scenario?.id} ${JSON.stringify(own[0].metadata?.request)}`];
				})
			);
			expect(labels.size).toBe(12);
			// The two of "Twice" send the same in both files
			expect(new Set(labels.values()).size).toBe(10);
			expect(
				run
					.of("onStart")
					.map(({ name }) => name)
					.sort()
			).toEqual([...Array(2).fill("Shop"), ...Array(2).fill("one > Users"), ...Array(2).fill("two > Users")]);
			expect(new Set(run.of("onStart").map(({ id }) => id)).size).toBe(6);
			expect(run.of("onComplete").map(({ passedTests }) => passedTests)).toEqual(Array(6).fill(2));
		});
	});

	it("T-46: members of a flow that run inside of a later one", async () => {
		const passed = await runReported(["reports/hidden-steps", "-t", "Pay"], { env: { STEPS: "1" } });
		expect(passed.story("Shop")).toEqual([
			"onStart Shop",
			"onTestCaseStart Checkout > Pay",
			"onTestCaseComplete Checkout > Pay passed",
			"onComplete Shop",
		]);
		const [{ steps }] = passed.of("onTestCaseComplete");
		expect(steps).toEqual(Array.from({ length: 9 }, (_, index) => `${index + 1} passed`));
		const artifacts = passed.of("artifacts").flatMap((test) => test.artifacts);
		const sent = artifacts.filter((line) => line.startsWith("1 step ")).map((line) => line.split(" ")[2]);
		expect(new Set(sent)).toEqual(new Set(steps.map((_, index) => `${index + 1}`)));

		const failed = await runReported(["reports/hidden-steps", "-t", "Pay"], { env: { FAIL: "Order" } });
		const [result] = failed.of("onTestCaseComplete");
		expect(result).toMatchObject({ name: "Checkout > Pay", status: "failed", failure: { step: 6 } });
		expect(result.steps).toHaveLength(6);
		expect(result.error).toMatch(/^"Order", which runs before "Pay" in "Checkout", failed: /);
	});

	it("T-48: a message that cannot be sent changes no result and gives one warning", async () => {
		const run = await runReported(["reports/unsent"], { config: "unsent.config.ts", env: { STEPS: "1" } });

		expect(run.named("passed")).toEqual(["Unsent > Passes"]);
		expect(run.named("failed")).toEqual(["Unsent > Fails"]);
		expect(run.tests.get("Unsent > Fails")?.errors[0]).toMatch(/^AssertionFailedError: Assertion failed: two is done/);
		expect(run.output.match(/Reporter "TesturioReporter" failed in recordArtifact\(\): too big/g)).toHaveLength(1);
	});

	it("T-48: a result that is too big arrives without its payloads", async () => {
		const env = { NO_PAYLOADS: "1", NEEDS_PAYLOADS: "1" };
		const run = await runReported(["reports/unsent"], { config: "unsent.config.ts", env });

		expect(run.of("onTestCaseComplete").map(({ status, steps }) => `${status} ${steps.length}`)).toEqual([
			"passed 4",
			"failed 3",
		]);
		expect(run.output.match(/Reporter "TesturioReporter" failed in recordArtifact\(\): too big/g)).toHaveLength(1);
	});

	it("T-119: Vitest keeps no payloads, unless a file of the run needs them at the end", async () => {
		const file = "reports/worker-artifacts";
		const env = { NEEDS_PAYLOADS: "1" };
		const run = await runReported([file], { env });
		expect(run.only("kept")).toEqual(["kept 0"]);
		expect(run.of("artifacts").map(({ artifacts, kept }) => [artifacts, kept])).toEqual([
			[["1 result passed Passes payloads 3"], 0],
		]);

		const blob = path.join(TEMP, `${randomUUID()}.json`);
		const withBlob = await runReported([file, "--reporter=blob", `--outputFile.blob=${blob}`], { env });
		rmSync(blob);
		expect(withBlob.of("artifacts").map(({ kept }) => kept)).toEqual([1]);
	});

	it("T-49: sends steps and payloads only when somebody needs them", async () => {
		const plain = await runReported(["basic.test.ts", "-t", "Get user"]);
		expect(plain.of("artifacts").map(({ artifacts }) => artifacts)).toContainEqual([
			"1 result passed Get user payloads 0",
		]);

		const verbose = await runReported(["basic.test.ts", "-t", "Get user"], { env: { VERBOSE: "1" } });
		expect(verbose.of("artifacts").map(({ artifacts }) => artifacts)).toContainEqual([
			"1 result passed Get user payloads 3",
		]);
	});

	it("sends no steps of a test case that ends at once", async () => {
		const run = await runReported(["basic.test.ts", "-t", "Get user"], { env: { STEPS: "1" } });
		expect(run.of("artifacts").map(({ artifacts }) => artifacts)).toContainEqual([
			"1 result passed Get user payloads 0",
		]);
	});

	it("T-49: sends nothing without the reporter of testurio", async () => {
		const run = await runReported(["basic.test.ts", "-t", "Get user"], { reporter: "./reports/artifacts-only.ts" });
		expect(run.exitCode).toBe(0);
		expect(run.of("artifacts").map(({ artifacts }) => artifacts)).toEqual([[]]);
	});
});
