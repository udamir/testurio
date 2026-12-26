/**
 * From results of testurio to results of Allure.
 */

import {
	AllureReporter,
	type AllureReporterOptions,
	type AllureWriter,
	convertStep,
	convertTestCase,
	FileSystemWriter,
} from "@testurio/reporter-allure";
import { scenario, type TestCaseResult, type TestStepResult, testCase } from "testurio";
import { describe, expect, it } from "vitest";
import { Probe } from "../helpers/probe-component";

type AllureResult = Parameters<AllureWriter["writeTestResult"]>[0];

/** Keeps in memory what a FileSystemWriter would write */
class MemoryWriter implements AllureWriter {
	readonly results: AllureResult[] = [];
	readonly children: string[][] = [];
	readonly attachments: Array<{ name: string; content: Buffer; type: string }> = [];
	environment: Record<string, string> = {};

	writeTestResult(result: AllureResult): void {
		this.results.push(result);
	}

	writeContainer({ children }: Parameters<AllureWriter["writeContainer"]>[0]): void {
		this.children.push(children);
	}

	writeEnvironment(info: Record<string, string>): void {
		this.environment = info;
	}

	writeAttachment(name: string, content: Buffer, type: string): string {
		return `source-${this.attachments.push({ name, content, type })}`;
	}
}

const step = (overrides: Partial<TestStepResult> = {}): TestStepResult => ({
	stepNumber: 1,
	type: "request",
	description: "getUser",
	status: "passed",
	passed: true,
	duration: 5,
	startTime: 1000,
	endTime: 1005,
	...overrides,
});

const caseResult = (overrides: Partial<TestCaseResult> = {}): TestCaseResult => ({
	testCaseId: "tc_1",
	name: "t",
	status: "passed",
	passed: true,
	duration: 5,
	startTime: 1000,
	endTime: 1005,
	steps: [],
	passedSteps: 0,
	failedSteps: 0,
	skippedSteps: 0,
	totalSteps: 0,
	warnings: [],
	...overrides,
});

const work = (name: string) => testCase(name, (test) => test.use(new Probe("p")).run("work"));

function memoryReporter(options?: AllureReporterOptions) {
	const reporter = new AllureReporter(options);
	const writer = new MemoryWriter();
	reporter.setWriter(writer);
	return { reporter, writer };
}

const payloadOf = (value: unknown) => {
	const writer = new MemoryWriter();
	const result = convertStep(step({ metadata: { request: value } }), 0, { includePayloads: true }, writer);
	expect(result.status).toBe("passed");
	expect(result.attachments).toEqual([{ name: "request", source: "source-1", type: writer.attachments[0].type }]);
	return writer.attachments[0];
};

describe("identity of a test", () => {
	it("T-RPT-10: is the scenario and the test case, the same in every run", async () => {
		const { reporter, writer } = memoryReporter();
		const users = scenario({ name: "users", components: [] }).addReporter(reporter);
		await users.run(work("get"));
		await users.run(work("get"));
		await scenario({ name: "orders", components: [] }).addReporter(reporter).run(work("get"));

		const [first, again, other] = writer.results;
		expect(writer.results.map(({ fullName }) => fullName)).toEqual(["users: get", "users: get", "orders: get"]);
		expect(again.historyId).toBe(first.historyId);
		expect(again.testCaseId).toBe(first.testCaseId);
		expect(other.historyId).not.toBe(first.historyId);
		expect(other.testCaseId).not.toBe(first.testCaseId);
		expect(writer.children).toEqual(writer.results.map(({ uuid }) => [uuid]));
	});

	it("T-115: is the same as in 0.9 for a scenario without a file", async () => {
		const { reporter, writer } = memoryReporter();
		const users = scenario({ name: "Users", components: [] }).addReporter(reporter);
		await users.run(work("Get user"), work("Get user"), work("Größe"));

		// Written by version 0.9.1
		const known = [
			"1dddfe56a86c70c90a16146f46db287f",
			"3c76a7a03a043c332c30794396579438",
			"ae91a53144bac77110db808dceeb2451",
		];
		expect(writer.results.map(({ historyId }) => historyId).sort()).toEqual(known);
		expect(writer.results.map(({ testCaseId }) => testCaseId).sort()).toEqual(known);
		expect(writer.results[0].fullName).toBe("Users: Get user");
	});

	it("T-RPT-10: tells test cases with one name in one scenario apart, in the order of their start", async () => {
		const { reporter, writer } = memoryReporter();
		const slow = (delay: number) =>
			testCase("same", (test) =>
				test.use(new Probe("p")).run(`${delay}`, () => new Promise((resolve) => setTimeout(resolve, delay)))
			);
		const run = scenario({ name: "s", components: [] }).addReporter(reporter);
		await run.run(slow(40), slow(1));
		await run.run(slow(1), slow(40));

		const idOf = (from: number, description: string) =>
			writer.results.slice(from, from + 2).find(({ steps }) => steps[0].name?.endsWith(description))?.historyId;
		expect(idOf(0, "- 40")).toBeDefined();
		expect(idOf(0, "- 40")).not.toBe(idOf(0, "- 1"));
		expect(idOf(2, "- 1")).toBe(idOf(0, "- 40"));
		expect(idOf(2, "- 40")).toBe(idOf(0, "- 1"));
	});

	it("T-RPT-10: is kept for scenarios that share a reporter and run at the same time", async () => {
		const { reporter, writer } = memoryReporter();
		const runs = ["a", "b"].map((name) => scenario({ name, components: [] }).addReporter(reporter));
		await Promise.all(runs.map((run) => run.run(work("one"), work("two"))));

		expect(writer.results.map(({ fullName }) => fullName).sort()).toEqual(["a: one", "a: two", "b: one", "b: two"]);
		const uuids = (name: string) =>
			writer.results.filter(({ fullName }) => fullName?.startsWith(name)).map(({ uuid }) => uuid);
		expect(writer.children.map((children) => children.sort()).sort()).toEqual(
			[uuids("a").sort(), uuids("b").sort()].sort()
		);
	});
});

describe("payloads", () => {
	const circular: Record<string, unknown> = { id: 1n };
	circular.self = circular;

	it.each([
		["circular with a bigint", circular, "json", { id: "1n", self: "[Circular]" }],
		["a bigint", 5n, "json", "5n"],
		["null", null, "json", null],
		["a symbol, a function and undefined in a list", [Symbol("s"), undefined], "json", ["Symbol(s)", null]],
	])("T-RPT-11: writes %s as JSON", (_name, value, extension, expected) => {
		const { name, content, type } = payloadOf(value);
		expect(name).toBe(`step-0-request.${extension}`);
		expect(type).toBe("application/json");
		expect(JSON.parse(content.toString())).toEqual(expected);
	});

	it("T-RPT-11: writes a string as text and bytes as they are", () => {
		expect(payloadOf("SELECT 1")).toEqual({
			name: "step-0-request.txt",
			content: Buffer.from("SELECT 1"),
			type: "text/plain",
		});
		const bytes = Uint8Array.from({ length: 256 }, (_, index) => index);
		const attachment = payloadOf(bytes);
		expect(attachment).toMatchObject({ name: "step-0-request.bin", type: "application/octet-stream" });
		expect(attachment.content.equals(bytes)).toBe(true);
	});

	it("T-RPT-11: writes 20 MB in one piece", () => {
		const size = 20 * 1024 * 1024;
		expect(payloadOf("x".repeat(size)).content.length).toBe(size);
		expect(payloadOf(Buffer.alloc(size, "x")).content.length).toBe(size);
		expect(JSON.parse(payloadOf({ text: "x y ".repeat(size / 4) }).content.toString()).text).toHaveLength(size);
	});

	it("T-RPT-11: survives metadata without payloads and fields that throw", () => {
		const convert = (metadata: unknown) => {
			const result = convertStep(Object.assign(step(), { metadata }), 0, { includePayloads: true }, new MemoryWriter());
			return result.attachments.length;
		};
		const throws = Object.defineProperty({}, "x", {
			enumerable: true,
			get: () => {
				throw new Error("no");
			},
		});
		expect([null, undefined, {}, { other: 1 }, { request: throws }].map(convert)).toEqual([0, 0, 0, 0, 1]);
	});

	it.each([false, undefined])("T-RPT-11: are left out with includePayloads: %s", (includePayloads) => {
		const writer = new MemoryWriter();
		convertStep(step({ metadata: { request: 1 } }), 0, { includePayloads }, writer);
		expect(writer.attachments).toEqual([]);
	});
});

describe("secrets", () => {
	class Login {
		password = "s3cret-class";
		note = "token=s3cret-note";
	}

	it("T-HOK-36: reach neither a result nor an attachment", () => {
		const { reporter, writer } = memoryReporter({
			includePayloads: true,
			environmentInfo: { API_TOKEN: "s3cret-environment", OS: "linux" },
		});
		const error = "password=s3cret-error";
		const steps = [
			step({ metadata: { request: new Login(), response: 'authorization: "Bearer s3cret-text"' } }),
			step({
				metadata: { request: Buffer.from('{"password":"s3cret-bytes","id":7}'), response: { inner: [new Login()] } },
			}),
			step({
				passed: false,
				status: "failed",
				description: "https://user:s3cret-url@host/",
				error,
				stackTrace: `Error: ${error}\n    at x.ts:1:1`,
				assertions: [{ passed: false, description: "api_key: s3cret-description", error }],
			}),
		];
		reporter.onStart({ name: "s", startTime: 1 });
		reporter.onTestCaseComplete(
			caseResult({ passed: false, status: "failed", error, stackTrace: `Error: ${error}`, steps })
		);
		reporter.onComplete({
			name: "s",
			passed: false,
			duration: 1,
			startTime: 1,
			endTime: 2,
			testCases: [],
			passedTests: 0,
			failedTests: 1,
			totalTests: 1,
			warnings: [],
		});

		const texts = writer.attachments.map(({ content }) => content.toString());
		const written = JSON.stringify([writer.results, writer.environment, texts]);
		expect(written).not.toContain("s3cret");
		expect(texts).toHaveLength(4);
		expect(JSON.parse(texts[0])).toEqual({ password: "***", note: "token=***" });
		expect(JSON.parse(texts[2])).toEqual({ password: "***", id: 7 });
		expect(writer.environment.OS).toBe("linux");
		expect(writer.results[0].steps[2].statusDetails.trace).toContain("at x.ts:1:1");
	});
});

describe("status", () => {
	it("T-RPT-08: comes from the result, not from the words of the error", () => {
		const statusOf = (status: TestCaseResult["status"], error: string) =>
			convertTestCase(
				caseResult({ passed: false, status, error, steps: [step({ passed: false, status, error })] }),
				{}
			);
		const failed = statusOf("failed", "no such user");
		const broken = statusOf("broken", "Expected assertion of the proxy");
		expect([failed.status, failed.steps[0].status]).toEqual(["failed", "failed"]);
		expect([broken.status, broken.steps[0].status]).toEqual(["broken", "broken"]);
	});

	it("T-RPT-08: of a check that threw another error is broken", () => {
		const assertions = [{ passed: true }, { passed: false, error: "x is not a function" }];
		const result = convertStep(step({ passed: false, status: "broken", assertions }), 0, {});
		expect(result.steps.map(({ status }) => status)).toEqual(["passed", "broken"]);
	});
});

describe("options of AllureReporter", () => {
	it("T-USE-43: default folder, which is not made before it is needed", () => {
		expect(new AllureReporter().getOptions().resultsDir).toBe("allure-results");
	});

	it.each([
		["resultsDir", 5],
		["resultsDir", ""],
		["tmsUrlPattern", "https://tms/"],
		["issueUrlPattern", 7],
		["includePayloads", "parameters"],
		["maxPayloadSize", 100],
		["labels", "owner"],
		["environmentInfo", "CI"],
		["defaultEpic", 1],
	])("T-USE-43: refuses %s: %j", (name, value) => {
		const create = () => Reflect.construct(AllureReporter, [{ [name]: value }]);
		expect(create).toThrow(expect.objectContaining({ name: "UsageError", code: "ERR_INVALID_OPTION" }));
		expect(create).toThrow(`Invalid option "${name}" for AllureReporter`);
	});

	it("T-USE-43: a FileSystemWriter tells the path that it cannot make", () => {
		expect(() => new FileSystemWriter(__filename)).toThrow(__filename);
	});
});
