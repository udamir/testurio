import type { TestResult } from "testurio";
import type { Component } from "testurio/internal";
import { expect } from "vitest";

/** After a run no component may be left running */
export function expectCleanEnd(...components: Array<Pick<Component, "name" | "getState">>): void {
	const left = components.filter((component) => !["created", "stopped"].includes(component.getState()));
	expect(left.map((component) => `${component.name}: ${component.getState()}`)).toEqual([]);
}

/** Error text of the test case with this name, "" when it has none */
export function errorOf(result: TestResult, name?: string): string {
	const testCase = name === undefined ? result.testCases[0] : result.testCases.find((entry) => entry.name === name);
	return testCase?.error ?? "";
}
