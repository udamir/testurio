/** What a package for another kind of test file does */

import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config";

/** The two fields of the fixture; a real plugin has a parser for its format */
function read(code: string) {
	const [, scenario = ""] = code.match(/^scenario: (.+)$/m) ?? [];
	return { scenario, steps: [...code.matchAll(/^ {2}- (.+)$/gm)].map(([, name]) => name) };
}

export default mergeConfig(
	base,
	defineConfig({
		test: { include: ["reports/*.scenario.yaml"] },
		plugins: [
			{
				name: "scenario-yaml",
				transform(code, id) {
					if (!id.endsWith(".scenario.yaml")) return undefined;
					const { scenario, steps } = read(code);
					// Written out one by one, so that `vitest list` and editors find their names
					const testCases = steps.map((step) => JSON.stringify(step)).map((name) => `testCase(${name}, work(${name}))`);
					return `
						import { scenarioTests } from "@testurio/vitest";
						import { scenario, testCase } from "testurio";
						import { service } from ${JSON.stringify(`${import.meta.dirname.replaceAll("\\", "/")}/lib.ts`)};
						const { components, work } = service("yaml");
						scenarioTests(scenario({ name: ${JSON.stringify(scenario)}, components }), [${testCases}]);
					`;
				},
			},
		],
	})
);
