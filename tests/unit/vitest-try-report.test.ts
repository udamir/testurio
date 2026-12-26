/**
 * What a try of a test sends to the reporter.
 */

import { setTimeout as pause } from "node:timers/promises";
import { type TestCaseResult, testCase } from "testurio";
import { beforeEach, expect, it, vi } from "vitest";
import type { ResultArtifact, StepArtifact } from "../../packages/vitest/src/messages";
import { TryReport } from "../../packages/vitest/src/try-report";

const { sent, settings } = vi.hoisted(() => ({
	sent: [] as string[],
	settings: { oneProcess: false, steps: true, payloads: false },
}));

vi.mock("../../packages/vitest/src/vitest-api", () => ({
	reporterSettings: () => settings,
	currentAttempt: () => 1,
	sendArtifact: async (_: unknown, { type }: StepArtifact | ResultArtifact) => void sent.push(type),
}));

const start = { startTime: 1, errors: [] };
const step = { stepNumber: 1, type: "waitEvent" as const, description: "Wait", startTime: 1 };
const result: TestCaseResult = {
	testCaseId: "1",
	name: "Pay",
	passed: true,
	status: "passed",
	startTime: 1,
	endTime: 2,
	duration: 1,
	steps: [],
	warnings: [],
	totalSteps: 0,
	passedSteps: 0,
	failedSteps: 0,
	skippedSteps: 0,
};

beforeEach(() => void sent.splice(0));

it("sends no steps of a test case that ends at once", async (context) => {
	const report = new TryReport(context, { shown: new Set(), places: [] });
	report.callbacks.onStepStart?.(step);
	report.add(result);
	// Nothing runs in between: the time that the computer needs does not matter
	await report.end(
		testCase("Pay", () => {}),
		start
	);
	await pause(120);
	expect(sent).toEqual(["testurio:result"]);
});

it("sends the steps of a test case that takes longer, before its result", async (context) => {
	const report = new TryReport(context, { shown: new Set(), places: [] });
	report.callbacks.onStepStart?.(step);
	await vi.waitFor(() => expect(sent).toEqual(["testurio:step"]));
	report.add(result);
	await report.end(
		testCase("Pay", () => {}),
		start
	);
	expect(sent).toEqual(["testurio:step", "testurio:result"]);
});
