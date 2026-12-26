/** The same three scenarios with scenario.run() and a reporter in the process of the test */

import { AllureReporter } from "@testurio/reporter-allure";
import { it } from "vitest";
import { make } from "./work";

const { ALLURE_OLD = "" } = process.env;

it.each(["good", "start", "stop"] as const)("%s", async (kind) => {
	const { scenario, testCases } = make(kind);
	scenario.addReporter(new AllureReporter({ resultsDir: ALLURE_OLD, includePayloads: "both" }));
	await scenario.run(testCases);
});
