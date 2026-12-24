/**
 * TestScenario Tests
 *
 * Tests for the new three-phase execution model TestScenario.
 */

import type { Component, ITestCaseContext, Step, TestScenarioConfig } from "testurio";
import { scenario, TestScenario, testCase } from "testurio";
import { describe, expect, it, vi } from "vitest";

/**
 * Mock step builder type for testing
 */
interface MockStepBuilder {
	doAction(description: string): void;
	onEvent(description: string): void;
}

/**
 * Mock component for testing the new execution model.
 * Implements the full Component interface.
 */
function createMockComponent(
	name: string,
	executeStepFn?: (step: Step, track: (error: Error, testCaseId?: string) => void) => Promise<void> | void
): Component<MockStepBuilder> {
	const hooks: Step[] = [];
	const unhandledErrors: { error: Error; testCaseId?: string }[] = [];
	let state: "created" | "starting" | "started" | "stopping" | "stopped" | "error" = "created";

	const component = {
		name,
		hooks,
		// State methods
		getState: vi.fn(() => state),
		isStarted: vi.fn(() => state === "started"),
		isStopped: vi.fn(() => state === "stopped"),
		// Hook methods
		registerHook: vi.fn((step: Step) => {
			hooks.push(step);
		}),
		executeStep: vi.fn(async (step: Step) => {
			if (executeStepFn) {
				await executeStepFn(step, (error: Error, testCaseId?: string) => {
					unhandledErrors.push({ error, testCaseId });
				});
			}
		}),
		clearHooks: vi.fn((_testCaseId?: string) => {
			hooks.length = 0;
		}),
		// Error tracking
		trackUnhandledError: (error: Error, testCaseId?: string) => {
			unhandledErrors.push({ error, testCaseId });
		},
		getUnhandledErrors: vi.fn(() => unhandledErrors.map((e) => e.error)),
		getUnhandledErrorEntries: vi.fn(() => [...unhandledErrors]),
		clearUnhandledErrors: vi.fn((testCaseId?: string) => {
			if (testCaseId === undefined) {
				unhandledErrors.length = 0;
				return;
			}
			const kept = unhandledErrors.filter((e) => e.testCaseId !== undefined && e.testCaseId !== testCaseId);
			unhandledErrors.length = 0;
			unhandledErrors.push(...kept);
		}),
		// Step builder factory
		createStepBuilder: vi.fn((context: ITestCaseContext) => ({
			// Return a mock step builder that registers steps
			doAction: (description: string) => {
				context.registerStep({
					id: `step_${Date.now()}_${Math.random()}`,
					type: "action",
					component: component as unknown as Step["component"],
					description,
					params: {},
					handlers: [],
					mode: "action",
					testCaseId: context.testCaseId,
				});
			},
			onEvent: (description: string) => {
				context.registerStep({
					id: `step_${Date.now()}_${Math.random()}`,
					type: "onEvent",
					component: component as unknown as Step["component"],
					description,
					params: {},
					handlers: [],
					mode: "hook",
					testCaseId: context.testCaseId,
				});
			},
		})),
		// Lifecycle
		start: vi.fn(async () => {
			state = "started";
		}),
		stop: vi.fn(async () => {
			state = "stopped";
		}),
	};

	return component as unknown as Component<MockStepBuilder>;
}

describe("TestScenario", () => {
	const createConfig = (): TestScenarioConfig => ({
		name: "Test Scenario",
		components: [createMockComponent("api")],
	});

	describe("constructor", () => {
		it("should create a scenario with config", () => {
			const testScenario = new TestScenario(createConfig());

			expect(testScenario).toBeInstanceOf(TestScenario);
		});

		it("should accept config with recording option", () => {
			const configWithRecording = {
				...createConfig(),
				recording: true,
			};

			const testScenario = new TestScenario(configWithRecording);

			expect(testScenario).toBeInstanceOf(TestScenario);
		});
	});

	describe("init/stop handlers", () => {
		it("should chain init handler", () => {
			const testScenario = new TestScenario(createConfig());

			const result = testScenario.init(() => {});

			expect(result).toBe(testScenario);
		});

		it("should chain stop handler", () => {
			const testScenario = new TestScenario(createConfig());

			const result = testScenario.stop(() => {});

			expect(result).toBe(testScenario);
		});
	});

	describe("run", () => {
		it("should run a single test case", async () => {
			const mockComponent = createMockComponent("api");
			const testScenario = new TestScenario({
				name: "Test",
				components: [mockComponent],
			});

			const tc = testCase("Simple Test", (test) => {
				const api = test.use(mockComponent);
				api.doAction("Action 1");
			});

			const result = await testScenario.run(tc);

			expect(result.passed, result.error).toBe(true);
			expect(result.totalTests).toBe(1);
			expect(result.passedTests).toBe(1);
			expect(result.failedTests).toBe(0);
		});

		it("should run multiple test cases", async () => {
			const mockComponent = createMockComponent("api");
			const testScenario = new TestScenario({
				name: "Test",
				components: [mockComponent],
			});

			const tc1 = testCase("Test 1", (test) => {
				const api = test.use(mockComponent);
				api.doAction("Action 1");
			});

			const tc2 = testCase("Test 2", (test) => {
				const api = test.use(mockComponent);
				api.doAction("Action 2");
			});

			const result = await testScenario.run(tc1, tc2);

			expect(result.passed, result.error).toBe(true);
			expect(result.totalTests).toBe(2);
			expect(result.passedTests).toBe(2);
		});

		it("should handle failing test cases", async () => {
			const failingComponent = createMockComponent("api", () => {
				throw new Error("Test failed");
			});
			const testScenario = new TestScenario({
				name: "Test",
				components: [failingComponent],
			});

			const tc = testCase("Failing Test", (test) => {
				const api = test.use(failingComponent);
				api.doAction("Failing action");
			});

			const result = await testScenario.run(tc);

			expect(result.passed).toBe(false);
			expect(result.failedTests).toBe(1);
		});

		it("should attribute an unhandled error only to its originating test case under parallel execution", async () => {
			// A shared component that records a test-case-attributed unhandled error
			// (mirrors how Subscriber tags adapter errors with the originating TC).
			const shared = createMockComponent("api", (step, track) => {
				if (step.description === "boom") {
					track(new Error("component failure in A"), step.testCaseId);
				}
			});
			const testScenario = new TestScenario({
				name: "Parallel error attribution",
				components: [shared],
			});

			const tcA = testCase("A fails", (test) => {
				test.use(shared).doAction("boom");
			});
			const tcB = testCase("B passes", (test) => {
				test.use(shared).doAction("noop");
			});

			// Parallel groups: each argument is its own concurrent group.
			const result = await testScenario.run(tcA, tcB);

			const a = result.testCases.find((t) => t.name === "A fails");
			const b = result.testCases.find((t) => t.name === "B passes");

			// A's unhandled error surfaces to A only.
			expect(a?.passed).toBe(false);
			expect(a?.error).toContain("component failure in A");
			// B is not cross-attributed A's error, and A's in-flight error was not
			// cleared by B's pre-run clear.
			expect(b?.passed).toBe(true);
		});

		it("should surface a scenario-level (untagged) unhandled error to every test case", async () => {
			// An untagged error (testCaseId === undefined) is scenario-level and must
			// remain visible to all test cases (backward-compatible behavior).
			const shared = createMockComponent("api", (step, track) => {
				if (step.description === "boom") {
					track(new Error("scenario-level failure"));
				}
			});
			const testScenario = new TestScenario({
				name: "Scenario-level error",
				components: [shared],
			});

			const tc = testCase("observes scenario error", (test) => {
				test.use(shared).doAction("boom");
			});

			const result = await testScenario.run(tc);

			expect(result.passed).toBe(false);
			expect(result.testCases[0]?.error).toContain("scenario-level failure");
		});

		it("should run init handler before tests", async () => {
			const mockComponent = createMockComponent("api");
			const initCalled = vi.fn();

			const testScenario = new TestScenario({
				name: "Test",
				components: [mockComponent],
			}).init((test) => {
				initCalled();
				// Init can register hooks
				const api = test.use(mockComponent);
				api.onEvent("Init event");
			});

			const tc = testCase("Test", (test) => {
				const api = test.use(mockComponent);
				api.doAction("Action");
			});

			const result = await testScenario.run(tc);

			expect(result.passed, result.error).toBe(true);
			expect(initCalled).toHaveBeenCalled();
		});

		it("should run stop handler after tests", async () => {
			const mockComponent = createMockComponent("api");
			const stopCalled = vi.fn();

			const testScenario = new TestScenario({
				name: "Test",
				components: [mockComponent],
			}).stop(() => {
				stopCalled();
			});

			const tc = testCase("Test", (test) => {
				const api = test.use(mockComponent);
				api.doAction("Action");
			});

			const result = await testScenario.run(tc);

			expect(result.passed, result.error).toBe(true);
			expect(stopCalled).toHaveBeenCalled();
		});

		it("should include summary in result", async () => {
			const mockComponent = createMockComponent("api");
			const testScenario = new TestScenario({
				name: "Test",
				components: [mockComponent],
			});

			const tc = testCase("Test", (test) => {
				const api = test.use(mockComponent);
				api.doAction("Action 1");
				api.doAction("Action 2");
			});

			const result = await testScenario.run(tc);

			expect(result.summary).toBeDefined();
			expect(result.summary?.totalTestCases).toBe(1);
			expect(result.summary?.totalSteps).toBe(2);
			expect(result.summary?.passRate).toBe(1);
		});

		it("should record duration", async () => {
			const slowComponent = createMockComponent("api", async () => {
				await new Promise((resolve) => setTimeout(resolve, 50));
			});
			const testScenario = new TestScenario({
				name: "Test",
				components: [slowComponent],
			});

			const tc = testCase("Test", (test) => {
				const api = test.use(slowComponent);
				api.doAction("Slow action");
			});

			const result = await testScenario.run(tc);

			expect(result.duration).toBeGreaterThanOrEqual(40);
			expect(result.startTime).toBeLessThan(result.endTime);
		});
	});

	describe("scenario factory", () => {
		it("should create a TestScenario instance", () => {
			const testScenario = scenario(createConfig());

			expect(testScenario).toBeInstanceOf(TestScenario);
		});
	});

	describe("sequential test execution", () => {
		it("should run array of tests sequentially", async () => {
			const mockComponent = createMockComponent("api");
			const testScenario = new TestScenario({
				name: "Test",
				components: [mockComponent],
			});

			const tc1 = testCase("Test 1", (test) => {
				const api = test.use(mockComponent);
				api.doAction("Action 1");
			});

			const tc2 = testCase("Test 2", (test) => {
				const api = test.use(mockComponent);
				api.doAction("Action 2");
			});

			const result = await testScenario.run([tc1, tc2]);

			expect(result.passed, result.error).toBe(true);
			expect(result.totalTests).toBe(2);
		});
	});

	describe("component lifecycle", () => {
		it("should start components before running tests", async () => {
			const mockComponent = createMockComponent("api");
			const testScenario = new TestScenario({
				name: "Test",
				components: [mockComponent],
			});

			const tc = testCase("Test", (test) => {
				const api = test.use(mockComponent);
				api.doAction("Action");
			});

			await testScenario.run(tc);

			expect(mockComponent.start).toHaveBeenCalled();
		});

		it("should stop components after running tests", async () => {
			const mockComponent = createMockComponent("api");
			const testScenario = new TestScenario({
				name: "Test",
				components: [mockComponent],
			});

			const tc = testCase("Test", (test) => {
				const api = test.use(mockComponent);
				api.doAction("Action");
			});

			await testScenario.run(tc);

			expect(mockComponent.stop).toHaveBeenCalled();
		});
	});
});
