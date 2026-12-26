/**
 * TestCase Class
 *
 * Represents a single test case with before/after hooks and test steps.
 * Supports metadata for integration with test reporters (e.g., Allure).
 */

import { captureSourceFrame, type SourceFrame } from "../components/base/expect/source-frame";
import type { Step } from "../components/base/step.types";
import { generateId } from "../utils";
import {
	callDeclaration,
	checkDeclaration,
	checkMetadata,
	checkSeverity,
	checkTestCaseName,
	checkText,
	type StepDeclaration,
} from "./argument-checks";
import type { Severity, TestCaseMetadata, TestCaseResult } from "./execution.types";
import type { TestCaseBuilder } from "./test-case-builder";
import { TestCaseRun, type TestCaseRunOptions } from "./test-case-run";

/** What a function that declares steps threw */
export interface DeclarationError {
	method: "before" | "testCase" | "after";
	error: unknown;
}

/**
 * TestCase - represents a single test case
 */
export class TestCase {
	readonly name: string;

	/** Where it was made. @internal */
	readonly place?: SourceFrame = captureSourceFrame();

	private currentId = generateId("tc_");
	private readonly testBuilder: StepDeclaration;
	private readonly beforeBuilders: StepDeclaration[] = [];
	private readonly afterBuilders: StepDeclaration[] = [];
	private _metadata: TestCaseMetadata = {};

	constructor(name: string, builder: StepDeclaration, metadata?: TestCaseMetadata) {
		checkTestCaseName(name);
		this.name = name;
		checkDeclaration({ method: "testCase", owner: this.owner }, name, builder);
		checkMetadata(this.owner, metadata);
		this.testBuilder = builder;
		if (metadata) {
			this._metadata = { ...metadata };
		}
	}

	/**
	 * Identifier of the last execution, which isolates its hooks from those of other test cases.
	 */
	get testCaseId(): string {
		return this.currentId;
	}

	// =========================================================================
	// Metadata Fluent API
	// =========================================================================

	/**
	 * Set test case ID (maps to Allure TestOps ID)
	 */
	id(value: string): this {
		this.checkText("id", value);
		this._metadata.id = value;
		return this;
	}

	/**
	 * Set epic for BDD hierarchy
	 */
	epic(value: string): this {
		this.checkText("epic", value);
		this._metadata.epic = value;
		return this;
	}

	/**
	 * Set feature for BDD hierarchy
	 */
	feature(value: string): this {
		this.checkText("feature", value);
		this._metadata.feature = value;
		return this;
	}

	/**
	 * Set story for BDD hierarchy
	 */
	story(value: string): this {
		this.checkText("story", value);
		this._metadata.story = value;
		return this;
	}

	/**
	 * Set severity level
	 */
	severity(value: Severity): this {
		checkSeverity("severity", this.owner, value);
		this._metadata.severity = value;
		return this;
	}

	/**
	 * Add multiple tags
	 */
	tags(...values: string[]): this {
		for (const value of values) this.checkText("tags", value);
		this._metadata.tags = [...(this._metadata.tags ?? []), ...values];
		return this;
	}

	/**
	 * Add a single tag
	 */
	tag(value: string): this {
		return this.tags(value);
	}

	/**
	 * Add an issue/bug tracker ID
	 */
	issue(id: string): this {
		this.checkText("issue", id, "id");
		this._metadata.issues = [...(this._metadata.issues ?? []), id];
		return this;
	}

	/**
	 * Set description in markdown format
	 */
	description(text: string): this {
		this.checkText("description", text, "text");
		this._metadata.description = text;
		return this;
	}

	/**
	 * Add a custom label
	 */
	label(name: string, value: string): this {
		this.checkText("label", name, "name");
		this.checkText("label", value);
		this._metadata.labels = { ...this._metadata.labels, [name]: value };
		return this;
	}

	/**
	 * Get metadata for reporters
	 */
	getMetadata(): TestCaseMetadata {
		return { ...this._metadata };
	}

	/**
	 * Define before hook (setup). Each call adds one.
	 */
	before(handler: StepDeclaration): this {
		checkDeclaration({ method: "before", owner: this.owner }, this.name, handler);
		this.beforeBuilders.push(handler);
		return this;
	}

	/**
	 * Define after hook (cleanup). Its steps run also when an earlier step failed. Each call adds one.
	 */
	after(handler: StepDeclaration): this {
		checkDeclaration({ method: "after", owner: this.owner }, this.name, handler);
		this.afterBuilders.push(handler);
		return this;
	}

	/**
	 * Build all steps using the provided builder
	 */
	buildSteps(builder: TestCaseBuilder): Step[] {
		const [failed] = this.declareSteps(builder);
		if (failed) throw failed.error;
		return builder.getSteps();
	}

	/**
	 * Call the functions that declare the steps. Those of after() are called also when an earlier one throws,
	 * so that what they clean up is not left behind.
	 * @internal
	 * @returns What they threw
	 */
	declareSteps(builder: TestCaseBuilder): DeclarationError[] {
		const failed: DeclarationError[] = [];
		const declare = (method: DeclarationError["method"], handler: StepDeclaration) => {
			try {
				callDeclaration(method, this.name, handler, builder);
			} catch (error) {
				failed.push({ method, error });
			}
		};

		builder.setPhase("before");
		for (const handler of this.beforeBuilders) {
			if (failed.length === 0) declare("before", handler);
		}
		builder.setPhase("test");
		if (failed.length === 0) declare("testCase", this.testBuilder);
		builder.setPhase("after");
		for (const handler of this.afterBuilders) declare("after", handler);
		return failed;
	}

	/** Every execution has its own id, because the same test case may run more than once at a time. @internal */
	renewId(): string {
		this.currentId = generateId("tc_");
		return this.currentId;
	}

	/**
	 * Execute the test case using three-phase execution
	 */
	async execute(builder: TestCaseBuilder, options?: TestCaseRunOptions): Promise<TestCaseResult> {
		return new TestCaseRun(this, builder, options).run();
	}

	private get owner(): string {
		return `test case "${this.name}"`;
	}

	private checkText(method: string, value: unknown, argument = "value"): void {
		checkText(method, this.owner, argument, value);
	}
}

/** Where `testCase()` was called; undefined when the stack does not tell */
export function placeOf(testCase: TestCase): SourceFrame | undefined {
	return testCase.place;
}

/**
 * Factory function for creating test cases
 *
 * @param name - Test case name
 * @param builder - Function that defines test steps
 * @param metadata - Optional metadata for reporters (Allure labels, tags, etc.)
 *
 * @example
 * // Basic usage
 * const tc = testCase("Get user", (test) => {
 *   test.use(apiClient).request("getUser", { id: 1 });
 * });
 *
 * @example
 * // With metadata object
 * const tc = testCase("Get user", (test) => { ... }, {
 *   epic: "User Management",
 *   feature: "User API",
 *   tags: ["api", "smoke"],
 * });
 *
 * @example
 * // With fluent API
 * const tc = testCase("Get user", (test) => { ... })
 *   .epic("User Management")
 *   .feature("User API")
 *   .tags("api", "smoke")
 *   .severity("critical");
 */
export function testCase(name: string, builder: StepDeclaration, metadata?: TestCaseMetadata): TestCase {
	return new TestCase(name, builder, metadata);
}
