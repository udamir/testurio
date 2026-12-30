/**
 * Runs one or more test cases against components, for tests that look at the results.
 */

import {
	DataSource,
	type TestCaseBuilder,
	type TestCaseResult,
	type TestResult,
	TestScenario,
	type TestScenarioConfig,
	testCase,
} from "testurio";
import { generateId } from "testurio/internal";
import { createFakeAdapter } from "../mocks/fakeDSAdapter";

type Build = (test: TestCaseBuilder) => void;
/** What a scenario takes: also the components of testurio/extend */
type Components = NonNullable<TestScenarioConfig["components"]>;

/** Test cases by their name, all at the same time */
export function runCases(
	components: Components,
	cases: Record<string, Build>,
	config: Partial<TestScenarioConfig> = {}
): Promise<TestResult> {
	const scenario = new TestScenario({ name: "scenario", ...config, components });
	return scenario.run(...Object.entries(cases).map(([name, build]) => testCase(name, build)));
}

/** One test case, or the error that kept it from running in `error` */
export async function runCase(
	components: Components,
	build: Build,
	config: Partial<TestScenarioConfig> = {}
): Promise<TestCaseResult> {
	const result = await runCases(components, { "the test": build }, config);
	return result.testCases[0];
}

/** A step that runs a function */
export function act(test: TestCaseBuilder, work: () => unknown): void {
	const steps = test.use(new DataSource(generateId("steps_"), { adapter: createFakeAdapter() }));
	steps.exec("runs a function", async () => work()).timeout(30_000);
}

/** Codes of the warnings */
export function warningsOf(result: TestCaseResult): string[] {
	return result.warnings.map(({ code }) => code);
}
