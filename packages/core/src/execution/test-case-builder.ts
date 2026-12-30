/**
 * Test Case Builder
 *
 * Main builder for creating test cases with fluent API.
 * This builder is agnostic to component types - it works with any Component
 * and relies on the component's createStepBuilder method for type inference.
 */

import type { Component, CreateComponentOptions, ITestCaseContext } from "../components/base";
import { captureSourceFrame, formatSourceFrame } from "../components/base/expect/source-frame";
import type { Step } from "../components/base/step.types";
import { stepOperation } from "../components/base/wait-message";
import { createError } from "../errors/create-error";
import { isGiven, resolveComponent } from "../extend/contract";
import { entryCall } from "../extend/entry";
import type { GivenComponent } from "../extend/types";
import { componentHint, duplicateComponent, invalidArgument, isComponent } from "./argument-checks";
import type { TestPhase } from "./execution.types";

/**
 * Pending component to be started
 */
export interface PendingComponent {
	component: Component;
	options: CreateComponentOptions;
}

/**
 * Test Case Builder
 *
 * Provides fluent API for building test cases.
 * Implements ITestCaseContext for step registration.
 */
export class TestCaseBuilder implements ITestCaseContext {
	private steps: Step[] = [];
	private currentPhase: TestPhase = "test";
	private pendingComponents: PendingComponent[] = [];
	/** Where each step was declared. V8 makes the text of a stack only when it is read. */
	private readonly declarations = new WeakMap<Step, { stack?: string }>();
	private firstCleanupStep?: number;
	/** Gets the error of a step that is declared when the test case runs already */
	private onLateStep?: (error: Error) => void;

	/**
	 * Test case ID for hook isolation.
	 * Set by TestCase.execute() before building steps.
	 */
	private _testCaseId?: string;
	private _testCaseName?: string;

	/** @param components - Components that the test case can see, by name. use() adds to it. */
	constructor(private components: Map<string, Component>) {}

	/**
	 * Set the test case ID for hook isolation.
	 * Called by TestCase.execute() before building steps.
	 */
	setTestCaseId(testCaseId: string, testCaseName?: string): void {
		this._testCaseId = testCaseId;
		this._testCaseName = testCaseName;
	}

	/**
	 * Get the current test case ID.
	 */
	get testCaseId(): string | undefined {
		return this._testCaseId;
	}

	get testCaseName(): string | undefined {
		return this._testCaseName;
	}

	/**
	 * Get current phase (ITestCaseContext implementation)
	 */
	get phase(): string {
		return this.currentPhase;
	}

	/**
	 * Get pending components to be started
	 */
	getPendingComponents(): PendingComponent[] {
		return [...this.pendingComponents];
	}

	/**
	 * Clear pending components after they've been processed
	 */
	clearPendingComponents(): void {
		this.pendingComponents = [];
	}

	/** Components that the steps can use */
	getComponents(): Component[] {
		return [...this.components.values()];
	}

	/**
	 * Set current phase (for internal use)
	 */
	setPhase(phase: TestPhase): void {
		this.currentPhase = phase;
	}

	/**
	 * Get all registered steps
	 */
	getSteps(): Step[] {
		return [...this.steps];
	}

	/** Index of the first step of after() */
	get cleanupFrom(): number {
		return this.firstCleanupStep ?? this.steps.length;
	}

	/** file:line:column of the call that declared a step */
	locate(step: Step): string | undefined {
		const stack = this.declarations.get(step)?.stack;
		const frame = stack ? captureSourceFrame(undefined, stack) : undefined;
		return frame && formatSourceFrame(frame);
	}

	/**
	 * End the declaration: from now on every new step is an error
	 * @internal
	 */
	seal(onLateStep: (error: Error) => void): void {
		this.onLateStep = onLateStep;
	}

	/**
	 * Register a step (ITestCaseContext implementation)
	 * Accepts Step object (pure data, no action function)
	 */
	registerStep(step: Step): void {
		this.checkNotSealed(step.type, stepOperation(step) ?? step.description);
		const declaration: { stack?: string } = {};
		Error.captureStackTrace(declaration, entryCall() ?? this.registerStep);
		this.declarations.set(step, declaration);
		if (this.currentPhase === "after") this.firstCleanupStep ??= this.steps.length;
		this.steps.push(step);
	}

	private checkNotSealed(method: string, operation: string | undefined): void {
		if (!this.onLateStep) return;
		const testCase = this._testCaseName ?? `${this.currentPhase}()`;
		const error = createError("ERR_STEP_ADDED_LATE", { method, operation, testCase });
		// The handler that called may catch it
		this.onLateStep(error);
		throw error;
	}

	/**
	 * Use a component and get its typed step builder.
	 *
	 * If the component is not already registered, it will be auto-registered
	 * with testCase scope (automatically cleaned up after the test case completes).
	 * Its name is known in this test case only.
	 *
	 * Works with any Component type - built-in (Client, Server, AsyncClient, AsyncServer)
	 * or custom components (like DataSource).
	 *
	 * @example
	 * ```typescript
	 * // Pre-registered component (in scenario.components)
	 * const tc = testCase("test", (test) => {
	 *   const api = test.use(apiClient);
	 *   api.request("getUsers", { method: "GET", path: "/users" });
	 * });
	 *
	 * // Dynamic component (auto-registered with testCase scope)
	 * const tc = testCase("test", (test) => {
	 *   const server = test.use(new Server("backend", { ... }));
	 *   const api = test.use(new Client("api", { ... }));
	 *   api.request("test", { method: "GET", path: "/test" });
	 *   server.onRequest("test", { method: "GET", path: "/test" }).mockResponse(() => ({ ... }));
	 * });
	 *
	 * // DataSource component
	 * const tc = testCase("test", (test) => {
	 *   const redis = test.use(cache);
	 *   redis.exec(async (client) => client.get("key"))
	 *     .assert((val) => val !== null);
	 * });
	 * ```
	 */
	use<TStepBuilder>(component: GivenComponent<TStepBuilder>): TStepBuilder;
	// The type of the steps comes from the same component as the steps
	use(given: object): unknown {
		if (!isComponent(given) && !isGiven(given)) {
			const owner = this._testCaseName === undefined ? undefined : `test case "${this._testCaseName}"`;
			throw invalidArgument({ method: "use", owner }, "component", "a component", given, componentHint(given));
		}
		const { component, steps } = resolveComponent(given);
		this.checkNotSealed("use", component.name);

		const known = this.components.get(component.name);
		if (known && known !== component) throw duplicateComponent(known, component);
		// Auto-register component if not already registered (with testCase scope)
		if (!known) {
			this.components.set(component.name, component);
			// Queue for starting with testCase scope (auto-cleanup)
			this.pendingComponents.push({
				component,
				options: { scope: "testCase" },
			});
		}

		// Return the step builder from the component
		return steps(this);
	}
}
