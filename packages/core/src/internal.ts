/**
 * Shared code for the other packages of testurio.
 *
 * Not part of the public interface: semantic versioning does not cover it, it may change with every
 * version. Use the names of `testurio` in your own code.
 */

export * from "./codecs/codec.utils";
export type { ExtractEventPayload, ExtractMessagePayload } from "./components/async-server/async-server.types";
export { recordAssertion } from "./components/base/assertion-recording";
export { noteDeclaration, runAssertion } from "./components/base/assertion-runner";
export { BaseComponent } from "./components/base/base.component";
export type {
	Component,
	ComponentAddresses,
	ComponentRole,
	FunctionMatcher,
	ITestCaseContext,
	PayloadMatcher,
	TraceIdMatcher,
	UnhandledError,
} from "./components/base/base.types";
export { createMessageMatcher, sleep, stampMetadata, withDesc } from "./components/base/base.utils";
export {
	addressOrFunctionCheck,
	checkBooleanOrObject,
	checkComponentOptions,
	checkLifetime,
} from "./components/base/component-options";
export { formatAddress, isKept } from "./components/base/component-roles";
export { connectFailure } from "./components/base/connection-traffic";
export type {
	Dispatch,
	DispatchOptions,
	HookDecision,
	HookOutcome,
	StepContext,
} from "./components/base/dispatch.types";
export { type SafeStringifyOpts, safeStringify } from "./components/base/expect/safe-stringify";
export { captureSourceFrame, pathBelow } from "./components/base/expect/source-frame";
export type { Hook } from "./components/base/hook.types";
export {
	BaseHookBuilder,
	type DescribedArguments,
	PayloadHookBuilder,
	type ProxyArguments,
} from "./components/base/hook-builder";
export { HookIndex, typedMatcher } from "./components/base/hook-index";
export { normalizeRetryPolicy, runWithRetry } from "./components/base/retry";
export type { RetryPolicy } from "./components/base/retry.types";
export { ServiceComponent } from "./components/base/service.component";
export { type Handler, resolveValue, type Step, type StepMode } from "./components/base/step.types";
export { BaseStepBuilder, type StepData } from "./components/base/step-builder";
export { ArrivalLog, stepLabel, stepOperation } from "./components/base/wait-message";
export * from "./components/datasource/adapter-options";
export type { ClientOf, ConfigOf } from "./components/datasource/datasource.types";
export { connectionError, driverText, hideSecrets, secretsOf } from "./components/datasource/driver-error";
export * from "./components/mq.base/message-options";
export type { IsLooseMode } from "./components/mq.base/mq.types";
export { SyncClientRequestBuilder } from "./components/sync-client/sync-client.step-builder";
export {
	type CatalogueCode,
	ERRORS,
	type ErrorCode,
	type VitestErrorCode,
	WARNINGS,
	type WarningCode,
} from "./errors/catalogue";
export * from "./errors/checks";
export * from "./errors/create-error";
export { addPlace, type TestPlace } from "./errors/place";
export {
	hexOf,
	isSecretField,
	plainValue,
	redactPair,
	redactText,
	redactValue,
	type ValuePair,
} from "./errors/redact";
export { type ErrorDetails, renderText } from "./errors/render";
export { describeValue, shorten, shortList } from "./errors/shorten";
export { DropMessageError } from "./errors/testurio-error";
export { checkReporter } from "./execution/argument-checks";
export type { StepExecutionResult, StepInfo, TestPhase } from "./execution/execution.types";
export type { SessionRunOptions } from "./execution/scenario-run";
export type { ScenarioSession, SessionOptions } from "./execution/scenario-session";
export {
	executeSteps,
	type StepExecutionOptions,
	splitMetadataAssertions,
	summarizeStepResults,
	toTestStepResult,
} from "./execution/step-executor";
export { placeOf } from "./execution/test-case";
export { type PendingComponent, TestCaseBuilder } from "./execution/test-case-builder";
export { errorText } from "./execution/test-failure";
export { composeResult, type ScenarioOutcome } from "./execution/test-result";
export { Deadline, patience, withLimit } from "./execution/time-limit";
export {
	type AsyncClientMessageType,
	type AsyncServerMessageType,
	type ClientMessages,
	DEFAULT_TIMEOUTS,
	type ExtractClientPayload,
	type ExtractServerPayload,
	type IsAsyncLooseMode,
	type IsSyncLooseMode,
	type ProtocolConnectParams,
	type ProtocolMessages,
	type ProtocolRequestOptions,
	type ProtocolService,
	type ServerMessages,
	type SyncOperationId,
} from "./protocols/base/base.types";
export { HttpClientAdapter, HttpServerAdapter } from "./protocols/http/http.adapters";
export type {
	ExpandHttpRequest,
	ExpandPath,
	ExtractPathParamNames,
	ExtractPathParams,
	HasPathParams,
	TransformHttpService,
	WithFlexibleHeaders,
	WithRequiredParams,
} from "./protocols/http/http.types";
export { NO_TLS, NOT_TRUSTED, ServerSockets, serverTls } from "./protocols/tls";
export { AssertionCollector } from "./recording/assertion-collector";
export { executionId, keyOfExecution } from "./recording/reporter";
export { ReporterQueue } from "./recording/reporter-queue";
export { createDeferred, type Deferred, generateId, toError } from "./utils";
export type {
	DefaultAsyncType,
	DefaultSyncType,
	ResolveAsyncType,
	ResolveSyncType,
} from "./validation/validation.types";
