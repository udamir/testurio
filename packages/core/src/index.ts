/**
 * Testurio Core
 *
 * A declarative test framework for testing distributed systems.
 * The core package has the components, the runner, reporters and the HTTP protocol.
 *
 * For additional protocols, install:
 * - @testurio/protocol-grpc - gRPC unary and streaming
 * - @testurio/protocol-ws - WebSocket
 * - @testurio/protocol-tcp - TCP/custom protocols
 *
 * For reporters:
 * - @testurio/reporter-allure - Allure TestOps integration
 *
 * @example
 * ```typescript
 * import { Client, HttpProtocol, Server, TestScenario, testCase } from "testurio";
 *
 * interface UserApi {
 *   getUser: {
 *     request: { method: "GET"; path: "/users/{id}" };
 *     response: { code: 200; body: { id: number; name: string } };
 *   };
 * }
 *
 * const backend = new Server("backend", {
 *   protocol: new HttpProtocol<UserApi>(),
 *   listenAddress: { host: "localhost", port: 3000 },
 * });
 * const api = new Client("api", {
 *   protocol: new HttpProtocol<UserApi>(),
 *   targetAddress: { host: "localhost", port: 3000 },
 * });
 *
 * const scenario = new TestScenario({ name: "API Test", components: [backend, api] });
 *
 * const tc = testCase("Get user", (test) => {
 *   test
 *     .use(backend)
 *     .onRequest("getUser", { method: "GET", path: "/users/{id}" })
 *     .mockResponse(() => ({ code: 200, body: { id: 1, name: "John" } }));
 *
 *   const client = test.use(api);
 *   client.request("getUser", { method: "GET", path: "/users/1" });
 *   client.onResponse("getUser").assert("has the id", (response) => response.body.id === 1);
 * });
 *
 * const result = await scenario.run(tc);
 * if (!result.passed) process.exitCode = 1;
 * ```
 */

// Everything here is covered by semantic versioning. What the packages of testurio share besides it
// is in `testurio/internal`. The list of names is checked by tests/types/public-exports.json.

// Codecs
export type { Codec, WireFormat } from "./codecs/codec.types";
export { defaultJsonCodec, JsonCodec, type JsonCodecOptions } from "./codecs/json.codec";

// Components, with the builders that their steps return
export {
	AsyncClient,
	type AsyncClientOptions,
	type KeptAsyncClientOptions,
} from "./components/async-client/async-client.component";
export { AsyncClientHookBuilder } from "./components/async-client/async-client.hook-builder";
export { AsyncClientStepBuilder } from "./components/async-client/async-client.step-builder";
export {
	AsyncServer,
	type AsyncServerOptions,
	type ProxyRoute,
	type ProxyTarget,
} from "./components/async-server/async-server.component";
export { AsyncServerHookBuilder } from "./components/async-server/async-server.hook-builder";
export { AsyncServerStepBuilder } from "./components/async-server/async-server.step-builder";
export type { ComponentState, Lifetime } from "./components/base/base.types";
export {
	type ArrayExpectation,
	type Expectation,
	expect,
	type NegatedExpectation,
	type NumericExpectation,
	type ObjectExpectation,
	type StringExpectation,
} from "./components/base/expect/expect";
export type { AssertPredicate } from "./components/base/hook-builder";
export type { RetryOptions, RetryPredicate } from "./components/base/retry.types";
export type { CustomStepTypes, StepMetadata, StepType, ValueOrFactory } from "./components/base/step.types";
export { DataSource } from "./components/datasource/datasource.component";
export { DataSourceHookBuilder } from "./components/datasource/datasource.hook-builder";
export { DataSourceStepBuilder } from "./components/datasource/datasource.step-builder";
export type {
	DataSourceAdapter,
	DataSourceAdapterEvents,
	DataSourceOptions,
	ExecContext,
	Unsubscribe,
} from "./components/datasource/datasource.types";
export type {
	IMQAdapter,
	IMQPublisherAdapter,
	IMQSubscriberAdapter,
	PublishResult,
} from "./components/mq.base/mq.adapter.types";
export type { MQPatterns } from "./components/mq.base/mq.patterns.types";
export type {
	AdapterTypeNeeded,
	AnySubscriberAdapter,
	HookMessage,
	HookName,
	MQAdapters,
	UnknownPublisherAdapter,
	UnknownSubscriberAdapter,
} from "./components/mq.base/mq.registry.types";
export type {
	DefaultTopics,
	Payload,
	PublishOptions,
	QueueMessage,
	Topic,
	TopicSchemas,
	Topics,
} from "./components/mq.base/mq.types";
export {
	Publisher,
	type PublisherConstructor,
	type PublisherOptions,
} from "./components/publisher/publisher.component";
export { PublisherStepBuilder } from "./components/publisher/publisher.step-builder";
export { SubscriberSubscribeStepBuilder } from "./components/subscriber/subscriber.action-step-builder";
export {
	Subscriber,
	type SubscriberConstructor,
	type SubscriberOptions,
} from "./components/subscriber/subscriber.component";
export { SubscriberHookBuilder } from "./components/subscriber/subscriber.hook-builder";
export { SubscriberStepBuilder } from "./components/subscriber/subscriber.step-builder";
export { Client, type ClientOptions } from "./components/sync-client/sync-client.component";
export { SyncClientHookBuilder } from "./components/sync-client/sync-client.hook-builder";
export {
	SyncClientRequestBuilder,
	SyncClientStepBuilder,
} from "./components/sync-client/sync-client.step-builder";
export { Server, type ServerOptions } from "./components/sync-server/sync-server.component";
export { SyncServerHookBuilder } from "./components/sync-server/sync-server.hook-builder";
export { SyncServerStepBuilder } from "./components/sync-server/sync-server.step-builder";

// Errors
export type { ErrorCode, WarningCode } from "./errors/catalogue";
export type { TestWarning } from "./errors/create-error";
export {
	AssertionFailedError,
	type AssertionFailedOptions,
	CodecError,
	type CodecOperation,
	ExpectAssertionError,
	type ExpectAssertionErrorParams,
	RetryTimeoutError,
	TesturioError,
	type TesturioErrorOptions,
	TimeoutError,
	TransportError,
	UsageError,
	ValidationError,
} from "./errors/testurio-error";

// Test cases, scenarios and their results
export type {
	AssertionResult,
	ResultAttachment,
	Severity,
	TestCaseMetadata,
	TestCaseResult,
	TestFailure,
	TestResult,
	TestStepResult,
	TestStepStart,
	TestStepStatus,
	TestSummary,
} from "./execution/execution.types";
export { stopKept } from "./execution/kept-components";
export { TestCase, testCase } from "./execution/test-case";
export { TestCaseBuilder } from "./execution/test-case-builder";
export { scenario, TestScenario, type TestScenarioConfig } from "./execution/test-scenario";

// Contract of the protocols
export { type AnswerWork, answerWork } from "./protocols/base/answer-work";
export { BaseAsyncProtocol, BaseProtocol, BaseSyncProtocol } from "./protocols/base/base.protocol";
export {
	type Address,
	type AsyncMessages,
	type AsyncValidationOptions,
	type ClientProtocolConfig,
	type ConnectionOptions,
	type DisconnectReason,
	type FailedAnswer,
	type IAsyncClientAdapter,
	type IAsyncProtocol,
	type IAsyncServerAdapter,
	type IBaseProtocol,
	type InvalidPart,
	type ISyncClientAdapter,
	type ISyncProtocol,
	type ISyncServerAdapter,
	type Message,
	type MessageDirection,
	type MessageMatcher,
	type MessageService,
	type MQValidationOptions,
	type Operations,
	type ProtocolContext,
	type ProtocolMessages,
	type RequestContext,
	type RequestOptions,
	type RequestOutcome,
	type RequestResult,
	type SchemaDefinition,
	type ServerMessages,
	type ServerProtocolConfig,
	type StatusFields,
	type SyncOperation,
	type SyncOperations,
	type SyncRequestOptions,
	type SyncValidationOptions,
	type TargetAddress,
	type TimeoutConfig,
	type TlsConfig,
	toRequestResult,
	type UnknownFields,
	type WithStatus,
} from "./protocols/base/base.types";

// HTTP protocol
export { HttpProtocol, type HttpProtocolOptions } from "./protocols/http/http.protocol";
export type {
	DefaultHttpOperations,
	HttpHeaders,
	HttpOperation,
	HttpOperations,
	HttpQuery,
	HttpRequest,
	HttpRequestOptions,
	HttpResponse,
	HttpService,
} from "./protocols/http/http.types";

// Reporters
export {
	CompositeReporter,
	ConsoleReporter,
	type EventRef,
	JsonReporter,
	type ScenarioRef,
	SilentReporter,
	type TestCaseEventRef,
	type TestCaseRef,
	type TestReporter,
} from "./recording/reporter";

// Schemas and the types that they give
export type {
	AsyncSchemaInput,
	InferAsyncMessages,
	InferMQTopics,
	InferSyncService,
	MQSchemaInput,
	SchemaLike,
	SyncSchemaInput,
} from "./validation/validation.types";
