/**
 * Types of `defineConfig({ run })`. `pnpm typecheck` is the test: the wrong calls are never made.
 */

import { type ConfigInput, defineConfig, type RunConfig } from "@testurio/cli";
import { AllureReporter } from "@testurio/reporter-allure";
import type { TestReporter } from "testurio";
import { describe, expect, expectTypeOf, it } from "vitest";

/** Compiled, never called */
const unused = (_call: () => unknown) => {};

describe("types of the section `run`", () => {
	it("T-66: takes the options of the command", () => {
		const own: TestReporter = { name: "own" };
		const config = defineConfig({
			generate: { sources: [{ input: "api.yaml" }] },
			run: {
				include: ["tests/**/*.test.ts"],
				exclude: ["tests/slow/**"],
				timeout: 30_000,
				failOnWarnings: true,
				verbose: true,
				reporters: [new AllureReporter({ includePayloads: true }), own],
			},
		});
		expect(config.run?.timeout).toBe(30_000);
		expectTypeOf(config).toEqualTypeOf<ConfigInput>();
		defineConfig({ run: {} });
		for (const view of ["auto", "live", "plain"] as const) defineConfig({ run: { view } });
		expectTypeOf<RunConfig["view"]>().toEqualTypeOf<"auto" | "live" | "plain" | undefined>();
		defineConfig({ run: { parallel: false } });
		defineConfig({ run: { parallel: true, maxWorkers: 4 } });
		defineConfig({ run: { parallel: true, maxWorkers: "50%" } });
		expectTypeOf<NonNullable<RunConfig["reporters"]>[number]>().toExtend<TestReporter>();
	});

	it("T-66: a mistake is an error of the compiler", () => {
		unused(() => [
			// @ts-expect-error - misspelled
			defineConfig({ run: { paralel: true } }),
			// @ts-expect-error - an option of Vitest
			defineConfig({ run: { retry: 2 } }),
			// @ts-expect-error - not a boolean
			defineConfig({ run: { parallel: "yes" } }),
			// @ts-expect-error - needs `parallel`
			defineConfig({ run: { maxWorkers: 4 } }),
			// @ts-expect-error - needs `parallel: true`
			defineConfig({ run: { parallel: false, maxWorkers: 4 } }),
			// @ts-expect-error - neither a number nor a percentage
			defineConfig({ run: { parallel: true, maxWorkers: "many" } }),
			// @ts-expect-error - milliseconds
			defineConfig({ run: { timeout: "30s" } }),
			// @ts-expect-error - no such view
			defineConfig({ run: { view: "on" } }),
			// @ts-expect-error - a list
			defineConfig({ run: { include: "tests" } }),
			// @ts-expect-error - a reporter of Vitest
			defineConfig({ run: { reporters: ["junit"] } }),
			// @ts-expect-error - the class instead of an object
			defineConfig({ run: { reporters: [AllureReporter] } }),
			// @ts-expect-error - a hook with a wrong name
			defineConfig({ run: { reporters: [{ name: "own", onTestcaseStart: () => {} }] } }),
		]);
	});
});
