/**
 * Step Types
 *
 * Core types for test steps - pure data structures.
 * Steps contain NO execution logic.
 */

import type { AssertionResult, ResultAttachment } from "../../execution/execution.types";
import type { Component } from "./base.types";

// =============================================================================
// Step Mode
// =============================================================================

/**
 * Step execution mode
 *
 * | Mode | Behavior | Examples |
 * |------|----------|----------|
 * | `action` | Execute immediately | `sendMessage`, `request`, `publish` |
 * | `hook` | Register, don't block | `onMessage`, `onRequest`, `onEvent` |
 * | `wait` | Register, block until match | `waitMessage`, `waitEvent` |
 */
export type StepMode = "action" | "hook" | "wait";

// =============================================================================
// Value or Factory
// =============================================================================

/**
 * A value that can be static or a factory function resolved at execution time.
 * Factory functions are called with no arguments — use closure variables for dynamic data.
 *
 * @example
 * ```typescript
 * let userId: string;
 * api.request("getUser", () => ({ method: "GET", path: `/users/${userId}` }));
 * ```
 */
export type ValueOrFactory<T> = T | (() => T);

/**
 * Resolve a ValueOrFactory to its concrete value.
 * If the value is a function, call it. Otherwise return as-is.
 */
export function resolveValue<T>(valueOrFactory: ValueOrFactory<T>): T {
	return typeof valueOrFactory === "function" ? (valueOrFactory as () => T)() : valueOrFactory;
}

// =============================================================================
// Handler
// =============================================================================

/**
 * Handler - pure data describing a handler operation
 *
 * Contains NO execute function - Component switches on `type`.
 */
export interface Handler<TType extends string = string, TParams = unknown> {
	type: TType;
	description?: string;
	params: TParams;
	/** Its result is the answer: a method of a module */
	answers?: boolean;
}

// =============================================================================
// Step
// =============================================================================

/**
 * Step types of your own components. Declare each one once, then a reporter can compare with it:
 *
 * @example
 * ```typescript
 * declare module "testurio" {
 *   interface CustomStepTypes {
 *     query: true;
 *   }
 * }
 * ```
 */
// biome-ignore lint/suspicious/noEmptyInterface: users add the fields
export interface CustomStepTypes {}

/** Steps of the components of testurio, and those of `CustomStepTypes` */
export type StepType =
	| "request"
	| "onRequest"
	| "waitRequest"
	| "onResponse"
	| "waitResponse"
	| "connect"
	| "disconnect"
	| "onConnection"
	| "waitConnection"
	| "onDisconnect"
	| "waitDisconnect"
	| "onBackendDisconnect"
	| "sendMessage"
	| "onMessage"
	| "waitMessage"
	| "sendEvent"
	| "broadcast"
	| "onEvent"
	| "waitEvent"
	| "publish"
	| "publishBatch"
	| "subscribe"
	| "unsubscribe"
	| "exec"
	| Extract<keyof CustomStepTypes, string>;

/**
 * What a step has sent and received, for reporters.
 *
 * A component of your own declares its further fields:
 *
 * @example
 * ```typescript
 * declare module "testurio" {
 *   interface StepMetadata {
 *     query?: string;
 *   }
 * }
 * ```
 */
export interface StepMetadata {
	/** Request of a client or server step; of `exec()` its description, or the text of its function */
	request?: unknown;
	/** Response of a client or server step, or the result of `exec()` */
	response?: unknown;
	/** Message or event, a list of them for `publishBatch()`, or the reason of a disconnect */
	message?: unknown;
	/** Parameters of `connect()` */
	payload?: unknown;
}

/**
 * Step - pure data describing a test step
 *
 * Contains NO action function - Component executes based on `type` and `params`.
 */
export interface Step<TType extends string = string, TParams = unknown> {
	/** A step of a module that checks what the system answers, for WARN_NOTHING_CHECKED of 083 */
	checks?: boolean;
	id: string;
	type: TType;
	component: Component;
	description?: string;
	params: TParams;
	handlers: Handler[];
	mode: StepMode;

	/**
	 * Test case ID for hook isolation.
	 * Set by StepBuilder from context.testCaseId.
	 * Used when creating Hook from Step.
	 */
	testCaseId?: string;

	/** Name of the test case, for messages */
	testCaseName?: string;

	/**
	 * Reporter-facing payload metadata.
	 *
	 * Components stamp request/response/message payload data here during
	 * `executeStep` (or in hook handlers like `handleIncomingRequest`). The
	 * runtime propagates the stamped object through `StepInfo` →
	 * `StepExecutionResult` → `TestStepResult` so reporters (e.g.
	 * `@testurio/reporter-allure` with `includePayloads`) can render per-step
	 * request / response payloads.
	 *
	 * `assertions` goes to its own field of the result.
	 *
	 * Use the {@link stampMetadata} helper to merge writes safely.
	 */
	metadata?: StepMetadata & { assertions?: AssertionResult[] };

	/** Files that the step has attached, for the result of its test case */
	attachments?: ResultAttachment[];
}
