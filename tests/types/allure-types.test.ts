/**
 * Types of the Allure reporter. `pnpm typecheck` is the test, the body only has to run.
 */

import type { AllureReporterOptions } from "@testurio/reporter-allure";
import { describe, expect, it } from "vitest";

describe("AllureReporterOptions", () => {
	it("T-RPT-13: has only the options that do something", () => {
		const options: AllureReporterOptions[] = [
			{ includePayloads: "attachments" },
			{ includePayloads: true },
			// @ts-expect-error payloads as parameters were removed
			{ includePayloads: "parameters" },
			// @ts-expect-error the option was removed
			{ maxPayloadSize: 100 },
		];
		expect(options).toHaveLength(4);
	});
});
