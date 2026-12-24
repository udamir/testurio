/**
 * Types of scenario() and its result. `pnpm typecheck` is the test, the bodies only have to run.
 */

import type { TestResult, TestScenario, TestScenarioConfig } from "testurio";
import { describe, expect, it } from "vitest";

describe("scenario()", () => {
	it("T-RPT-16: has no recording", () => {
		const configs: TestScenarioConfig[] = [
			{ name: "s", timeout: 100, stopTimeout: 100, failOnWarnings: true },
			// @ts-expect-error the option was removed
			{ name: "s", recording: true },
		];
		// @ts-expect-error the method was removed
		const recorder = (scenario: TestScenario) => scenario.getRecorder();
		// @ts-expect-error the field was removed
		const interactions = (result: TestResult) => result.interactions;

		expect([configs, recorder, interactions]).toHaveLength(3);
	});
});
