/**
 * The configuration of a user, with the reporters for all files.
 */

import { AllureReporter } from "@testurio/reporter-allure";
import TesturioReporter from "@testurio/vitest/reporter";
import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		// Otherwise Vitest takes the cache of this repository, sees another lockfile and deletes it under the running tests
		fsModuleCachePath: "node_modules/.vitest-cache",
		reporters: [new TesturioReporter({ reporters: [new AllureReporter({ resultsDir: "allure" })] })],
	},
});
