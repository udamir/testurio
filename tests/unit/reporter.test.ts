/**
 * Reporter Tests
 */

import { WriteStream } from "node:tty";
import { stripVTControlCharacters } from "node:util";
import type { TestCaseResult, TestResult, TestStepResult } from "testurio";
import { CompositeReporter, ConsoleReporter, JsonReporter, SilentReporter } from "testurio";
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";

// Mock test result
const createTestResult = (overrides?: Partial<TestResult>): TestResult => ({
	name: "Test Scenario",
	passed: true,
	duration: 100,
	startTime: Date.now() - 100,
	endTime: Date.now(),
	testCases: [],
	passedTests: 1,
	failedTests: 0,
	totalTests: 1,
	warnings: [],
	summary: {
		totalTestCases: 1,
		passedTestCases: 1,
		failedTestCases: 0,
		totalSteps: 2,
		passedSteps: 2,
		failedSteps: 0,
		totalDuration: 100,
		averageDuration: 100,
		passRate: 1,
	},
	...overrides,
});

const createTestCaseResult = (overrides?: Partial<TestCaseResult>): TestCaseResult => ({
	testCaseId: "tc_1",
	name: "Test Case",
	status: "passed",
	passed: true,
	duration: 50,
	startTime: Date.now() - 50,
	endTime: Date.now(),
	steps: [],
	passedSteps: 1,
	failedSteps: 0,
	skippedSteps: 0,
	totalSteps: 1,
	warnings: [],
	...overrides,
});

const createStepResult = (overrides?: Partial<TestStepResult>): TestStepResult => ({
	stepNumber: 1,
	type: "waitMessage",
	status: "passed",
	passed: true,
	duration: 10,
	description: "Wait 10ms",
	startTime: Date.now() - 10,
	endTime: Date.now(),
	...overrides,
});

describe("ConsoleReporter", () => {
	let reporter: ConsoleReporter;
	let consoleSpy: MockInstance;

	beforeEach(() => {
		reporter = new ConsoleReporter();
		consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
	});

	it("should have name 'console'", () => {
		expect(reporter.name).toBe("console");
	});

	it("should log on start", () => {
		reporter.onStart({ name: "Test", startTime: Date.now() });

		expect(consoleSpy).toHaveBeenCalled();
	});

	it("should log on test case complete", () => {
		reporter.onTestCaseComplete(createTestCaseResult());

		expect(consoleSpy).toHaveBeenCalled();
	});

	it("should log on complete", () => {
		reporter.onComplete(createTestResult());

		expect(consoleSpy).toHaveBeenCalled();
	});

	it("should log steps in verbose mode", () => {
		const verboseReporter = new ConsoleReporter({ verbose: true });
		const stepSpy = vi.spyOn(console, "log").mockImplementation(() => {});

		verboseReporter.onTestCaseStart({ name: "Test" });
		verboseReporter.onStepComplete(createStepResult());

		expect(stepSpy).toHaveBeenCalled();
	});

	describe("T-124: colours", () => {
		const { stdout } = process;
		const original = { isTTY: stdout.isTTY, getColorDepth: stdout.getColorDepth };

		afterEach(() => {
			vi.unstubAllEnvs();
			Object.assign(stdout, original);
		});

		it.each([
			["in a terminal", true, {}, true],
			["in a pipe", false, {}, false],
			["in a terminal with NO_COLOR", true, { NO_COLOR: "1" }, false],
			["in a terminal without colours", true, { TERM: "dumb" }, false],
			["in a pipe with FORCE_COLOR", false, { FORCE_COLOR: "1" }, true],
		])("%s", (_, isTTY, env, hasColors) => {
			for (const name of ["NO_COLOR", "FORCE_COLOR", "CI", "NODE_DISABLE_COLORS"]) vi.stubEnv(name, undefined);
			for (const [name, value] of Object.entries({ TERM: "xterm-256color", ...env })) vi.stubEnv(name, value);
			// A terminal knows its colours from the environment
			Object.assign(stdout, { isTTY, getColorDepth: WriteStream.prototype.getColorDepth });

			const colored = new ConsoleReporter({ verbose: true });
			colored.onStepComplete(createStepResult());
			colored.onStepComplete(createStepResult({ passed: false, status: "failed" }));

			const lines = consoleSpy.mock.calls.map(([line]) => line);
			expect(lines.map(stripVTControlCharacters)).toEqual(["    ✓ Wait 10ms (10ms)", "    ✗ Wait 10ms (10ms)"]);
			const codes = ["    \u001b[32m✓\u001b[39m Wait 10ms (10ms)", "    \u001b[31m✗\u001b[39m Wait 10ms (10ms)"];
			expect(lines).toEqual(hasColors ? codes : lines.map(stripVTControlCharacters));
		});
	});
});

describe("JsonReporter", () => {
	let reporter: JsonReporter;
	let consoleSpy: MockInstance;

	beforeEach(() => {
		reporter = new JsonReporter();
		consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
	});

	it("should have name 'json'", () => {
		expect(reporter.name).toBe("json");
	});

	it("should output JSON on complete", () => {
		const result = createTestResult();
		reporter.onComplete(result);

		expect(consoleSpy).toHaveBeenCalled();
		const output = reporter.getOutput();
		expect(() => JSON.parse(output)).not.toThrow();
	});

	it("should output compact JSON when prettyPrint is false", () => {
		const compactReporter = new JsonReporter({ prettyPrint: false });
		vi.spyOn(console, "log").mockImplementation(() => {});

		compactReporter.onComplete(createTestResult());

		const output = compactReporter.getOutput();
		expect(output).not.toContain("\n");
	});
});

describe("SilentReporter", () => {
	let reporter: SilentReporter;

	beforeEach(() => {
		reporter = new SilentReporter();
	});

	it("should have name 'silent'", () => {
		expect(reporter.name).toBe("silent");
	});

	it("should collect results", () => {
		const result = createTestResult();
		reporter.onComplete(result);

		expect(reporter.getResults()).toHaveLength(1);
		expect(reporter.getLastResult()).toEqual(result);
	});

	it("should return undefined when no results", () => {
		expect(reporter.getLastResult()).toBeUndefined();
	});
});

describe("CompositeReporter", () => {
	const scenario = { id: "scenario_1", name: "Test" };
	let reporter: CompositeReporter;
	let silent1: SilentReporter;
	let silent2: SilentReporter;

	beforeEach(() => {
		silent1 = new SilentReporter();
		silent2 = new SilentReporter();
		reporter = new CompositeReporter([silent1, silent2]);
	});

	it("should have name 'composite'", () => {
		expect(reporter.name).toBe("composite");
	});

	it("should call all reporters on complete", () => {
		const result = createTestResult();
		reporter.onComplete({ ...result, scenario });

		expect(silent1.getResults()).toHaveLength(1);
		expect(silent2.getResults()).toHaveLength(1);
	});

	it("should call all reporters on start", () => {
		const onStartSpy1 = vi.fn();
		const onStartSpy2 = vi.fn();

		const mockReporter1 = {
			name: "mock1",
			onStart: onStartSpy1,
			onComplete: () => {},
		};
		const mockReporter2 = {
			name: "mock2",
			onStart: onStartSpy2,
			onComplete: () => {},
		};

		const composite = new CompositeReporter([mockReporter1, mockReporter2]);
		composite.onStart({ name: "Test", startTime: Date.now(), scenario });

		expect(onStartSpy1).toHaveBeenCalled();
		expect(onStartSpy2).toHaveBeenCalled();
	});

	it("should add reporter", () => {
		const silent3 = new SilentReporter();
		reporter.addReporter(silent3);

		const result = createTestResult();
		reporter.onComplete({ ...result, scenario });

		expect(silent3.getResults()).toHaveLength(1);
	});

	it("should remove reporter by name", () => {
		reporter.removeReporter("silent");

		const result = createTestResult();
		reporter.onComplete({ ...result, scenario });

		// Both were removed since they have the same name
		expect(silent1.getResults()).toHaveLength(0);
		expect(silent2.getResults()).toHaveLength(0);
	});
});
