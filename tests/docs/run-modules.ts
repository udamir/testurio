/**
 * Runs blocks of the documentation that were written as modules into a folder.
 */

import path from "node:path";
import { TestCase, TestScenario } from "testurio";
import { expect } from "vitest";

interface Example {
	name: string;
	line: number;
	hidden: boolean;
}

/** Runs the test cases of the blocks, which must pass without a warning. Returns their number. */
export async function runModules(directory: string, modules: Example[]): Promise<number> {
	const print = console.log;
	const done = new Set<unknown>();
	let scenario = new TestScenario({ name: "Examples" });
	console.log = () => {};
	try {
		for (const { name, line, hidden } of modules) {
			const values = Object.values<unknown>(await import(path.join(directory, `${name}.ts`)));
			if (hidden) continue;
			scenario = values.findLast((value) => value instanceof TestScenario) ?? scenario;

			// A block that runs its test case itself keeps the result
			const results = values.filter(isResult);
			const testCases = values.filter((value) => value instanceof TestCase && !done.has(value));
			for (const testCase of testCases) done.add(testCase);
			if (results.length === 0 && testCases.length > 0) {
				results.push(await scenario.run(testCases.filter((value) => value instanceof TestCase)));
			}
			for (const { error, warnings, testCases: cases } of results) {
				const findings = [error, ...warnings, ...cases.flatMap((result) => [result.error, ...result.warnings])];
				expect({ line, findings: findings.filter(Boolean) }).toEqual({ line, findings: [] });
			}
		}
	} finally {
		console.log = print;
	}
	return done.size;
}

function isResult(value: unknown): value is Awaited<ReturnType<TestScenario["run"]>> {
	return typeof value === "object" && value !== null && "testCases" in value && "passed" in value;
}
