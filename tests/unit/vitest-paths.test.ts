/**
 * Lines of the user in Vitest, with the paths of Windows. Runs on every system.
 */

import { describe, expect, it, TestRunner } from "vitest";
import { failureOf } from "../../packages/vitest/src/failure";
import { locate } from "../../packages/vitest/src/vitest-api";

describe("Paths of Windows", () => {
	it("T-114: the stack of a failure has each line of the user once, and no line of a package", () => {
		const stackTrace = [
			"Error: no",
			"    at toBe (D:/my app/node_modules/testurio/dist/index.mjs:1:2)",
			"    at query (file:///D:/my%20app/node_modules/pg/index.js:1:2)",
			"    at check (D:/my app/tests/x.test.ts:3:4)",
			"    at check (file:///d:/my%20app/tests/x.test.ts:3:4)",
			"    at d:\\my app\\tests\\x.test.ts:5:6",
			"    at tests/x.test.ts:7:8",
		].join("\n");
		const { stack } = failureOf({ stackTrace });

		expect(stack?.split("\n").slice(1)).toEqual([
			"    at check (D:/my app/tests/x.test.ts:3:4)",
			"    at d:\\my app\\tests\\x.test.ts:5:6",
		]);
	});

	it.each([
		["D:\\my app\\x.test.ts", { line: 3, column: 4 }],
		["d:/My App/x.test.ts", { line: 3, column: 4 }],
		["D:\\my app\\cases.ts", { line: 1, column: 1 }],
	])("T-114: a test case made in %s", (file, location) => {
		const test = TestRunner.getCurrentTest();
		if (test?.type !== "test") throw new Error("Not in a test");
		const task = { ...test, file: { ...test.file, filepath: "D:/my app/x.test.ts" }, location: { line: 1, column: 1 } };
		locate(task, { file, line: 3, column: 4 });
		expect(task.location).toEqual(location);
	});
});
