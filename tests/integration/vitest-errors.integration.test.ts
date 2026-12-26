/**
 * What a failed test case shows in Vitest, for each protocol.
 */

import { beforeAll, describe, expect, it } from "vitest";
import { firstPlace, lineOf, runVitest, type VitestRun } from "../helpers/run-vitest";

describe("Failed test cases", { timeout: 60_000 }, () => {
	let run: VitestRun;
	beforeAll(async () => {
		run = await runVitest(["errors.test.ts"]);
	}, 60_000);

	it.each([
		["HTTP > Predicate", "AssertionFailedError: Assertion failed: is ok", "predicate", 'step 3/3 onResponse("work")'],
		["HTTP > Native expect", "ExpectAssertionError: ", "expect", 'step 3/3 onResponse("work")'],
		["HTTP > Throwing mock", "TesturioError: mock is broken", "mock", 'mockResponse of onRequest("work")'],
		["gRPC > Unary", "ExpectAssertionError: ", "grpc", 'step 3/3 onResponse("GetUser"), Client "caller"'],
		["WebSocket > Event", "ExpectAssertionError: ", "event", 'waitEvent("answer"), AsyncClient "reader"'],
		["TCP > Event", "ExpectAssertionError: ", "event", 'waitEvent("answer"), AsyncClient "reader"'],
	])("T-42: %s shows the step, the reason and the line", (name, start, mark, step) => {
		const [error] = run.tests.get(name)?.errors ?? [];
		expect(error.startsWith(start)).toBe(true);
		expect(error).toContain(step);
		expect(firstPlace(error)).toBe(`errors.test.ts:${lineOf("errors.test.ts", `// LINE ${mark}`)}`);
	});

	it("T-42: a failed expect() shows its line once in the stack", () => {
		const [error] = run.tests.get("HTTP > Native expect")?.errors ?? [];
		expect(error.match(/^\s+at /gm)).toHaveLength(1);
	});

	it("T-42: Vitest shows the difference, without secrets", () => {
		expect(run.output).toContain('-   "label": "two",\n+   "label": "one",');
		expect(run.output).toContain('Expected: "Bob"\nReceived: "Alice"');
		expect(run.output).toContain('-   "password": "***",');
		expect(run.output).not.toContain("s3cret");
	});

	it("T-42: a failed test case leaves the next one alone", () => {
		expect(run.named("passed")).toEqual(["WebSocket > Good", "TCP > Good"]);
	});
});
