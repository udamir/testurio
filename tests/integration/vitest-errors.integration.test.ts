/**
 * What a failed test case shows in Vitest, for each protocol.
 */

import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { readable } from "../helpers/readable";
import { runReported } from "../helpers/reported";
import { firstPlace, lineOf, runVitest, TEMP, type VitestRun } from "../helpers/run-vitest";

describe("Failed test cases", { timeout: 60_000 }, () => {
	let run: VitestRun;
	beforeAll(async () => {
		run = await runVitest(["errors.test.ts"]);
	}, 60_000);

	it.each([
		["HTTP > Predicate", "AssertionFailedError: Assertion failed: is ok", "predicate", 'step 3/3 onResponse("work")'],
		["HTTP > Native expect", "ExpectAssertionError: ", "expect", 'step 3/3 onResponse("work")'],
		["HTTP > Vitest expect", "AssertionError: ", "vitest", 'step 3/3 onResponse("work")'],
		["HTTP > Node assert", "AssertionError: ", "node", 'step 3/3 onResponse("work")'],
		["HTTP > Throw", "TesturioError: not two", "throw", 'step 3/3 onResponse("work")'],
		["HTTP > Async", "AssertionError: ", "async", 'step 3/3 onResponse("work")'],
		["HTTP > Made before", "TesturioError: made before", "declared", 'step 3/3 onResponse("work")'],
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

	it("T-42: a failed expect() of Vitest shows its difference and its line once", () => {
		const [error] = run.tests.get("HTTP > Vitest expect")?.errors ?? [];
		expect(run.output).toContain('-   "label": "of Vitest",\n+   "label": "one",');
		expect(error.match(/^\s+at /gm)).toHaveLength(1);
		expect(error).toMatch(/, errors\.test\.ts:\d+:\d+$/m);
	});

	it("T-112: shows the difference once, in the diff of Vitest", () => {
		const [error] = run.tests.get("HTTP > Native expect")?.errors ?? [];
		expect(error).toContain('  Expected: toEqual {\n  "label": "two"\n}\n  Received: {\n  "label": "one"\n}\n  At: ');
		expect(error).not.toContain("Diff:");
		// Vitest shows none for this one
		expect(run.tests.get("HTTP > Undefined expected")?.errors[0]).toContain("Diff: \n  - undefined\n  + {");
	});

	it.each([
		["with NO_COLOR", {}],
		["with colours in the terminal", { NO_COLOR: undefined, FORCE_COLOR: "1" }],
	])("T-112: no colour codes in the files of JSON and JUnit, %s", async (_, env) => {
		const junit = path.join(TEMP, `${randomUUID()}.xml`);
		const colored = await runVitest(["errors.test.ts", "--reporter=junit", `--outputFile.junit=${junit}`], { env });
		const text = readFileSync(junit, "utf8") + [...colored.tests.values()].flatMap(({ errors }) => errors).join("\n");
		rmSync(junit);
		expect(text).toContain("Received: {");
		expect(text).not.toMatch(/\[\d+m/);
		expect(/\[3[12]m/.test(colored.output)).toBe("FORCE_COLOR" in env);
	});

	it("T-42: a failed test case leaves the next one alone", () => {
		expect(run.named("passed")).toEqual(["WebSocket > Good", "TCP > Good"]);
	});

	it("T-43: no secret reaches any report, also with all payloads", async () => {
		const base = path.join(TEMP, randomUUID());
		const env = { VERBOSE: "1", STEPS: "1", ALLURE_DIR: `${base}-allure` };
		const secrets = await runReported(["reports/secrets", "--reporter=junit", `--outputFile.junit=${base}.xml`], {
			env,
		});
		const allure = readdirSync(env.ALLURE_DIR).map((name) => readFileSync(path.join(env.ALLURE_DIR, name), "utf8"));
		const reports = {
			lines: secrets.output,
			junit: readFileSync(`${base}.xml`, "utf8"),
			json: JSON.stringify([...secrets.tests.values()]),
			allure: allure.join("\n"),
			reporter: secrets.events.join("\n"),
		};
		rmSync(`${base}.xml`);
		rmSync(env.ALLURE_DIR, { recursive: true });

		expect(secrets.named("passed")).toEqual(["Login > Passes"]);
		expect(secrets.named("failed")).toHaveLength(3);
		for (const [name, text] of Object.entries(reports)) {
			expect(text, name).toContain("***");
			expect(readable(text), name).not.toContain("s3cret");
		}
		expect(reports.lines).toContain('-   "token": "***",\n+   "token": "*** (other value)",');
		expect(reports.lines).toContain(`"hex": "${Buffer.from("token=").toString("hex")}*** (other value)"`);
		expect(reports.lines).toContain('"authorization":"***"');
		expect(reports.lines).toContain("refused: password=***");
	});
});
