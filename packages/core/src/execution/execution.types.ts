/**
 * Execution Types
 *
 * Types for test execution: steps, results, metadata.
 */

import type { TestWarning } from "../errors/create-error";

// =============================================================================
// Test Phase & Step Types
// =============================================================================

/**
 * Test execution phase
 */
export type TestPhase = "init" | "before" | "test" | "after" | "stop";

/**
 * Step types
 */
export type StepType =
	// Connection management
	| "connect"
	| "disconnect"
	// Async protocol operations
	| "sendMessage"
	| "waitForMessage"
	// Sync protocol operations
	| "request"
	| "onResponse"
	| "waitForResponse"
	// Utility operations
	| "wait"
	| "waitUntil"
	| "assert"
	// Hook registration (internal)
	| "registerHook"
	// Custom operations
	| "custom";

/**
 * Test step - represents a single action in the test flow
 */
export interface TestStep {
	id?: string;
	type: StepType;
	componentName?: string;
	messageType?: string;
	phase: TestPhase;
	timeout?: number;
	description?: string;
	action: () => Promise<void> | void;
	metadata?: Record<string, unknown>;
}

/**
 * Step execution context
 */
export interface StepExecutionContext {
	currentStep: TestStep;
	totalSteps: number;
	stepIndex: number;
	testContext: Record<string, unknown>;
	abortSignal?: AbortSignal;
}

/**
 * Step info for execution results.
 * Contains only the data needed for reporting, no action function.
 */
export interface StepInfo {
	type: string;
	componentName?: string;
	description?: string;
	/** Message, event or topic that the step is about */
	messageType?: string;
	metadata?: Record<string, unknown>;
}

/** What went wrong, for reports */
export interface TestFailure {
	/** "failed": a check of the test did not pass; "broken": everything else */
	status: "failed" | "broken";
	/** Code of the error; missing for errors that are not from testurio */
	code?: string;
	/** Class of the error */
	label: string;
	/** The original object */
	error: unknown;
	/** Number of the step, from 1 */
	step?: number;
	component?: string;
	expected?: unknown;
	actual?: unknown;
	/** file:line:column of the check, or of the step */
	sourceLocation?: string;
}

/**
 * "failed": a check did not pass; "broken": another error; "skipped": not run because of an earlier one
 */
export type TestStepStatus = "passed" | "failed" | "broken" | "skipped";

/**
 * Step execution result
 */
export interface StepExecutionResult {
	step: StepInfo;
	/** Missing only in results that were not made by executeSteps() */
	status?: TestStepStatus;
	passed: boolean;
	duration: number;
	startTime: number;
	endTime: number;
	error?: Error;
	failure?: TestFailure;
	result?: unknown;
	metadata?: Record<string, unknown>;
}

// =============================================================================
// Test Metadata
// =============================================================================

/**
 * Severity levels for test cases
 */
export type Severity = "blocker" | "critical" | "normal" | "minor" | "trivial";

/**
 * Test case metadata interface
 */
export interface TestCaseMetadata {
	id?: string;
	issues?: string[];
	epic?: string;
	feature?: string;
	story?: string;
	severity?: Severity;
	tags?: string[];
	labels?: Record<string, string>;
	description?: string;
}

// =============================================================================
// Test Results
// =============================================================================

/**
 * Test step result (simplified for reporting)
 */
export interface TestStepResult {
	stepNumber: number;
	type: string;
	description: string;
	componentName?: string;
	messageType?: string;
	status: TestStepStatus;
	/** True for the status "passed" only */
	passed: boolean;
	/** 0 for a skipped step */
	duration: number;
	startTime: number;
	endTime: number;
	error?: string;
	stackTrace?: string;
	/** Payloads and notes of the component, without secrets */
	metadata?: Record<string, unknown>;
	assertions?: AssertionResult[];
}

/** A step that starts now */
export type TestStepStart = Pick<
	TestStepResult,
	"stepNumber" | "type" | "description" | "componentName" | "messageType" | "startTime"
>;

/**
 * Assertion result
 */
export interface AssertionResult {
	passed: boolean;
	description?: string;
	expected?: unknown;
	actual?: unknown;
	error?: string;
	/** Place of the check in the test: file:line:column */
	sourceLocation?: string;
	metadata?: Record<string, unknown>;
}

/**
 * Test case result
 */
export interface TestCaseResult {
	/** New for every execution of a test case */
	testCaseId: string;
	name: string;
	status: "passed" | "failed" | "broken";
	passed: boolean;
	duration: number;
	startTime: number;
	endTime: number;
	steps: TestStepResult[];
	passedSteps: number;
	failedSteps: number;
	/** Steps that did not run because an earlier one failed */
	skippedSteps: number;
	totalSteps: number;
	/** Text of the first error, with its place in the test. Further errors are listed below it. */
	error?: string;
	stackTrace?: string;
	/** The first error */
	failure?: TestFailure;
	/** Findings that do not fail the test case unless `failOnWarnings` is set */
	warnings: TestWarning[];
	assertions?: AssertionResult[];
	testCaseMetadata?: TestCaseMetadata;
	metadata?: Record<string, unknown>;
}

/**
 * Test summary statistics
 */
export interface TestSummary {
	totalTestCases: number;
	passedTestCases: number;
	failedTestCases: number;
	totalSteps: number;
	passedSteps: number;
	failedSteps: number;
	skippedSteps?: number;
	totalDuration: number;
	averageDuration: number;
	passRate: number;
}

/**
 * Test scenario result
 */
export interface TestResult {
	name?: string;
	passed: boolean;
	duration: number;
	startTime: number;
	endTime: number;
	testCases: TestCaseResult[];
	passedTests: number;
	failedTests: number;
	totalTests: number;
	/** Findings about the whole run. Those of a test case are in its result. */
	warnings: TestWarning[];
	summary?: TestSummary;
	metadata?: Record<string, unknown>;
	/** Errors outside of the test cases: start, init(), stop() and the stop of components */
	error?: string;
	/** Stack trace of the first of them */
	stackTrace?: string;
}

/**
 * Test execution options
 */
export interface TestExecutionOptions {
	failFast?: boolean;
	timeout?: number;
	concurrency?: number;
	retry?: number;
	retryDelay?: number;
	[key: string]: unknown;
}

/**
 * Test execution status
 */
export type TestExecutionStatus = "pending" | "running" | "passed" | "failed" | "skipped" | "timeout" | "cancelled";
