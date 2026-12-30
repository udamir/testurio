/**
 * Every error and warning: its class and its text.
 *
 * `{name}` stands for a field of `details`. An empty field leaves no gap, and a line whose only
 * values are missing is left out. Codes are part of the public API, texts are not.
 */

export const ERRORS = {
	ERR_INVALID_OPTION: {
		type: "UsageError",
		text: ['Invalid option "{path}" for {owner}: expected {expected}, received {received}.', "  Fix: {hint}"],
	},
	ERR_INVALID_ARGUMENT: {
		type: "UsageError",
		text: ['{method}() of {owner}: argument "{argument}" must be {expected}, received {received}.', "  Fix: {hint}"],
	},
	ERR_DUPLICATE_COMPONENT: {
		type: "UsageError",
		text: [
			'{what|Two different components are named} "{name}" ({typeA} and {typeB}).',
			"  Fix: {hint|give every component its own name, or pass the same object to use().}",
		],
	},
	ERR_ASYNC_BUILDER: {
		type: "UsageError",
		text: [
			'The function given to {method}("{name}") returned a promise. Steps are declared synchronously; an await inside it runs before any step does.',
			'  Fix: remove async, and do asynchronous work in a step, for example dataSource.exec("seed", async (client) => ...).',
		],
	},
	ERR_SCENARIO_RUNNING: {
		type: "UsageError",
		text: [
			'Scenario "{scenario}" is already running{nested}.',
			"  Fix: {hint|await the first run(), or pass all test cases to one call: run(a, b) runs them in parallel, run([a, b]) one after another.}",
		],
	},
	ERR_COMPONENT_IN_USE: {
		type: "UsageError",
		text: [
			'{componentType} "{component}" of scenario "{scenario}" is in use by scenario "{otherScenario}", which is still running.',
			"  Fix: create one component for each scenario, or run the scenarios one after another.",
		],
	},
	ERR_STEP_ADDED_LATE: {
		type: "UsageError",
		text: [
			'{method}("{operation}") was called while test case "{testCase}" was already running. Steps can only be declared inside the function given to testCase(), before() and after().',
			"  Fix: move the call out of the handler.",
		],
	},
	ERR_HOOK_OUTSIDE_TEST_CASE: {
		type: "UsageError",
		text: [
			'Subscriber "{component}": {method}("{topic}") is declared in {phase}(). Hooks of a Subscriber must be registered inside testCase() bodies.',
			"  Fix: move it into the function given to testCase(), before() or after().",
		],
	},
	ERR_RESPONSE_WITHOUT_REQUEST: {
		type: "UsageError",
		text: [
			'Client "{component}": {method}("{operation}"{traceId}) has no request before it. Requests declared so far: {declared}.',
			'  Fix: call request("{operation}", ...) before it, or correct the name.',
		],
	},
	ERR_HANDLER_AFTER_ANSWER: {
		type: "UsageError",
		text: [
			'{componentType} "{component}": {handler}() after {answer}() in {hook}("{operation}") would never run.',
			"  Fix: put {handler}() before {answer}().",
		],
	},
	ERR_MODULE_CONTRACT: {
		type: "UsageError",
		text: [
			'{componentType} "{component}" was made for another version of testurio: by {madeBy} with contract {contract}, this is {version} with contract {known}.',
			"  Fix: install a version of the module for this testurio.",
		],
	},
	ERR_OTHER_COPY: {
		type: "UsageError",
		text: [
			'{componentType} "{component}" comes from testurio {madeBy}, but testurio {version} runs this scenario.',
			"  Fix: install one version of testurio, or let the module take the component as an argument.",
		],
	},
	ERR_OVERLAPPING_MOCK: {
		type: "UsageError",
		text: [
			'Test cases "{testCaseA}" and "{testCaseB}" run in parallel and both handle {kind} "{operation}" on {componentType} "{component}". The message cannot be assigned to one of them.',
			"  Fix: give each hook a matcher that only its own message passes, use one server for each test case, or run them one after another: run([a, b]).",
		],
	},
	ERR_UNKNOWN_OPERATION: {
		type: "UsageError",
		text: [
			'{componentType} "{component}": unknown operation "{operation}". {reason}',
			"  Known operations: {known}",
			"  Fix: {hint}",
		],
	},
	ERR_INVALID_ROUTE: {
		type: "UsageError",
		text: [
			'Server "{component}": invalid route "{method} {path}" for "{operation}": {reason}.',
			"  Fix: write the path as /users/{id}.",
		],
	},
	ERR_INVALID_SCHEMA: {
		type: "UsageError",
		text: [
			'Invalid schema for {owner}: "{path}" has no parse() function, received {received}.',
			"  Fix: pass schema objects (for example zod). Paths of .proto files belong to the option protoPath.",
		],
	},
	ERR_INVALID_TLS: {
		type: "UsageError",
		text: [
			'{componentType} "{component}": option "tls.{field}" {reason}.',
			'  Fix: pass the PEM text, for example readFileSync("server.crt", "utf8").',
		],
	},
	ERR_PROXY_LOOP: {
		type: "UsageError",
		text: [
			'Proxy "{component}" would send its traffic back to itself: {ring}.',
			"  Fix: set targetAddress to the real backend.",
		],
	},
	ERR_INIT_FAILED: {
		type: "TesturioError",
		text: ['init() of scenario "{scenario}" failed in {step}: {reason}'],
	},
	ERR_COMPONENT_START: {
		type: "TransportError",
		text: ['{componentType} "{component}" could not start on {address}: {reason}.', "  Fix: {hint}"],
	},
	ERR_COMPONENT_STOP: {
		type: "TesturioError",
		text: ['{componentType} "{component}" did not stop cleanly: {reason}.'],
	},
	ERR_CLEANUP_FAILED: {
		type: "TesturioError",
		text: ['stop() of scenario "{scenario}" failed in {step}: {reason}'],
	},
	ERR_TEST_TIMEOUT: {
		type: "TimeoutError",
		text: [
			'Test case "{testCase}" did not finish within {timeout} ms. It was in {step} for {elapsed} ms.',
			"  Waiting for: {pending}",
		],
	},
	ERR_NOT_STARTED: {
		type: "UsageError",
		text: [
			'{componentType} "{component}" is not started (state: {state}), {method}() needs {needed|a running component}.',
			"  Fix: {hint|list it in components of the scenario, or call use() inside the test case.}",
		],
	},
	ERR_KEPT_TARGET: {
		type: "UsageError",
		text: [
			'{componentType} "{component}" has lifetime "{lifetime}", but {targetType} "{target}" ({address}), to which it connects, has lifetime "{targetLifetime}". The connection would end with each {targetLifetime}.',
			"  Fix: use the same lifetime for both.",
		],
	},
	ERR_INTERNAL: {
		type: "TesturioError",
		text: ["Internal error in {owner}: {reason}. Please report it with the test that caused it."],
	},
	ERR_CONNECT: {
		type: "TransportError",
		text: ['{componentType} "{component}" could not connect to {address}: {reason}.', "  Fix: {hint}"],
	},
	ERR_CONNECT_TIMEOUT: {
		type: "TimeoutError",
		text: [
			'{componentType} "{component}" got no connection to {address} within {timeout} ms.',
			'  Fix: check host, port and firewall, or raise the option "timeout" of the protocol.',
		],
	},
	ERR_TLS_VERIFY: {
		type: "TransportError",
		text: [
			'{componentType} "{component}" does not trust the certificate of {address}: {reason}.',
			"  Fix: pass the certificate authority as tls.ca, or set tls.insecureSkipVerify: true for a test server.",
		],
	},
	ERR_NOT_CONNECTED: {
		type: "UsageError",
		text: [
			'{componentType} "{component}" is not connected, {method}("{operation}") needs an open connection{ending}.',
			"  Fix: {hint|call connect() before it, or set autoConnect: true.}",
		],
	},
	ERR_ALREADY_CONNECTED: {
		type: "UsageError",
		text: [
			'AsyncClient "{component}" is already connected{owner}.',
			"  Fix: call disconnect() first, or use one client for each connection.",
		],
	},
	ERR_CONNECTION_CLOSED: {
		type: "TransportError",
		text: [
			'Connection closed while waiting for {awaited} on {componentType} "{component}": {reason}',
			"  Arrived before: {arrived}",
		],
	},
	ERR_REQUEST_FAILED: {
		type: "TransportError",
		text: ['{componentType} "{component}": request "{operation}" to {address} failed: {reason}.'],
	},
	ERR_REQUEST_TIMEOUT: {
		type: "TimeoutError",
		text: ['{componentType} "{component}": no response to "{operation}" from {address} within {timeout} ms{progress}.'],
	},
	ERR_UPSTREAM: {
		type: "TransportError",
		text: ['Proxy "{component}": backend {address} failed for "{operation}": {reason}.'],
	},
	ERR_WAIT_TIMEOUT: {
		type: "TimeoutError",
		text: [
			'Timeout after {timeout}ms: {componentType} "{component}" waited for {awaited}.',
			"  Arrived instead: {arrived}",
			"  Nearest hook: {nearest}",
			"  Fix: {hint}",
		],
	},
	ERR_STRICT_ORDER: {
		type: "UsageError",
		text: [
			'Strict ordering violation: {awaited} arrived {elapsed} ms before {method}() of {componentType} "{component}" started, and the step has strictOrder: true.',
			"  Fix: {hint}",
		],
	},
	ERR_ACTION_TIMEOUT: {
		type: "TimeoutError",
		text: ['Timeout after {timeout}ms: {componentType} "{component}" did not end {method}.'],
	},
	ERR_STEP_TIMEOUT: {
		type: "TimeoutError",
		text: ['Step timeout after {timeout}ms: {componentType} "{component}" {method}("{description}"){attempts}.'],
	},
	ERR_RETRY_TIMEOUT: {
		type: "RetryTimeoutError",
		text: [
			"Retry exhausted after {elapsed}ms / {attempts} attempt(s) for {target}.",
			"  last result: {lastResult}",
			"  last error: {lastError}",
		],
	},
	ERR_NO_MATCHER: {
		type: "UsageError",
		text: [
			"The check {description} checks nothing: expect() was called without a matcher.",
			"  Fix: call one, for example {example}",
		],
	},
	ERR_ASSERTION: {
		type: "AssertionFailedError",
		text: ["Assertion failed: {description}", "  The predicate returned {returned}.", "  Received: {actual}"],
	},
	ERR_EXPECT: {
		type: "ExpectAssertionError",
		text: [
			"Assertion failed: {description}",
			"  at {sourceLocation}",
			"",
			"  Expected: {operator} {expected}",
			"  Received: {actual}",
			"",
			"  Diff: {diff}",
		],
	},
	ERR_MATCHER_TYPE: {
		type: "ExpectAssertionError",
		text: [
			"Assertion failed: {operator} needs {needed}, received {type}",
			"  at {sourceLocation}",
			"  Received: {actual}",
		],
	},
	ERR_VALIDATION: {
		type: "ValidationError",
		text: [
			'{kind} failed: {direction} "{operation}" ({schemaOf}) of {componentType} "{component}" does not match its schema.',
			"  {issues}",
			"  Received: {actual}",
		],
	},
	ERR_NO_SCHEMA: {
		type: "ValidationError",
		text: [
			'No schema registered for {direction} "{operation}" of {componentType} "{component}", validate() needs one.',
			"  Fix: pass it to validate(schema) or to the schema option of the protocol. Registered: {known}",
		],
	},
	ERR_HANDLER_THREW: {
		type: "TesturioError",
		text: [
			"{reason}",
			'  Thrown by: {function} of {componentType} "{component}" ({errorName})',
			"  The answer was: {answer}",
		],
	},
	ERR_MATCHER_THREW: {
		type: "TesturioError",
		text: [
			'The matcher of {hook}("{operation}") on {componentType} "{component}" threw {errorName}: {reason}',
			"  Received: {actual}",
		],
	},
	ERR_INVALID_ANSWER: {
		type: "UsageError",
		text: ['{componentType} "{component}": {method}() of "{operation}" returned {received}, expected {expected}.'],
	},
	ERR_ENCODE: {
		type: "CodecError",
		text: [
			'Failed to encode "{operation}" with {codec} codec on {componentType} "{component}": {reason}',
			"  Value: {actual}",
			"  Fix: {hint}",
		],
	},
	ERR_DECODE: {
		type: "CodecError",
		text: [
			'Failed to decode a message with {codec} codec on {componentType} "{component}": {reason}',
			"  Received: {actual}",
		],
	},
	ERR_MESSAGE_ENVELOPE: {
		type: "CodecError",
		text: [
			'{componentType} "{component}" received a message without a type from codec "{codec}".',
			"  Expected: { type: string, payload: unknown }",
			"  Received: {actual}",
			"  Fix: use a codec whose decode() returns that shape.",
		],
	},
	ERR_CODEC_BINDING: {
		type: "CodecError",
		text: ["ProtobufCodec: {reason}", "  Bindings: {bindings}"],
	},
	ERR_FRAME_TOO_LARGE: {
		type: "TransportError",
		text: [
			'{componentType} "{component}": message of {size} bytes is larger than {limit} bytes ({limitName}).',
			"  Fix: raise {limitName}, or check delimiter and lengthFieldLength on both sides.",
		],
	},
	ERR_FRAME_INCOMPLETE: {
		type: "TransportError",
		text: [
			'{componentType} "{component}": the connection ended with an incomplete message ({received} bytes{expected}).',
			"  Received: {actual}",
		],
	},
	ERR_TEST_CASE_ENDED: {
		type: "UsageError",
		text: [
			'{componentType} "{component}": {what|signal was aborted at} the end of {subject}.',
			"  Fix: stop this work when signal is aborted.",
		],
	},
	ERR_EVENT_TWICE: {
		type: "UsageError",
		text: [
			'{componentType} "{component}" has two events "{event}", and a hook for one never gets the other.',
			'  Fix: call event("{event}") once, outside of steps(), and use of() for its names.',
		],
	},
	ERR_NAME_UNKNOWN: {
		type: "UsageError",
		text: [
			'{componentType} "{component}": no {what|event} has the name "{name}". Names: {names}.',
			"  Fix: correct the name, or declare the step that gives it.",
		],
	},
	ERR_LINK_UNKNOWN: {
		type: "UsageError",
		text: [
			'AsyncServer "{component}": no connection is linked as "{linkId}". Links: {links}.',
			'  Fix: declare onConnection("{linkId}") or waitConnection("{linkId}") before this step.',
		],
	},
	ERR_LINK_DUPLICATE: {
		type: "UsageError",
		text: [
			'AsyncServer "{component}": two open connections match the link "{linkId}".',
			"  Fix: use one linkId for each connection and tell them apart with a matcher.",
		],
	},
	ERR_PROTO_LOAD: {
		type: "UsageError",
		text: [
			"{owner}: cannot load {file}: {reason}.",
			"  Fix: check protoPath; imports are searched relative to {dirs}.",
		],
	},
	ERR_GRPC_NAME: {
		type: "UsageError",
		text: ['{owner}: {kind} "{name}" {reason}. Available: {known}.'],
	},
	ERR_GRPC_MESSAGE: {
		type: "UsageError",
		text: ['{componentType} "{component}": "{operation}" needs {expected}, received {received}.', "  Fix: {hint}"],
	},
	ERR_PUBLISH: {
		type: "TransportError",
		text: ['Publisher "{component}": publishing to "{topic}" failed: {reason}{entries}.'],
	},
	ERR_SUBSCRIBE: {
		type: "TransportError",
		text: ['Subscriber "{component}" could not subscribe to {topics}: {reason}.', "  Fix: {hint}"],
	},
	ERR_JOIN_TIMEOUT: {
		type: "TimeoutError",
		text: [
			'Subscriber "{component}": consumer group "{groupId}" was not joined within {timeout} ms for {topics}.',
			"  Fix: raise groupJoinTimeoutMs, or lower group.initial.rebalance.delay.ms on the test broker.",
		],
	},
} as const;

export const WARNINGS = {
	WARN_UNUSED_HOOK: {
		text: ['{componentType} "{component}": {hook}("{operation}") was never called.', "  Arrived instead: {arrived}"],
	},
	WARN_UNEXPECTED_MESSAGE: {
		text: [
			'{componentType} "{component}": {count} unexpected {kind} "{operation}"{answer}.',
			"  Nearest hook: {nearest}",
		],
	},
	WARN_UNREACHABLE_MOCK: {
		text: [
			'{componentType} "{component}": the mock for "{operation}" in step {second} can never answer, step {first} answers every call.',
			"  Fix: give both a matcher, or return different answers from one mock.",
		],
	},
	WARN_OPEN_STREAM: {
		text: [
			'{componentType} "{component}": the body of the answer to "{operation}" is a stream that did not end in time, so nobody got the answer.',
			"  Fix: close the stream. A body is sent when all of it has been read.",
		],
	},
	WARN_NO_STEPS: {
		text: ["{subject} has no {missing}, nothing was tested."],
	},
	WARN_DUPLICATE_TEST_NAME: {
		text: ['{count} test cases are named "{testCase}"; reports cannot tell them apart.'],
	},
	WARN_NO_RECEIVER: {
		text: ['{componentType} "{component}": {method}("{operation}") reached nobody.'],
	},
	WARN_UNKNOWN_FIELD: {
		text: [
			'{componentType} "{component}": "{operation}" has fields that {message} does not know: {fields}. They are not sent.',
		],
	},
	WARN_KEPT_RECONNECTED: {
		text: [
			'{componentType} "{component}" keeps its connection, but it had ended ({reason}). A new connection was opened.',
			"  What belonged to the old one is gone: login, subscriptions.",
		],
	},
	WARN_PAGE_ERROR: {
		text: ['{componentType} "{component}": the page threw {errorName}: {reason}'],
	},
	WARN_UNEXPECTED_DIALOG: {
		text: [
			'{componentType} "{component}": no onDialog() took the {kind} "{text}", so it was {answer}.',
			"  Fix: answer it with onDialog() before the step that opens it.",
		],
	},
	WARN_PAGE_CONNECTION: {
		text: ['{componentType} "{component}": the {kind} {address} of the page does not work: {reason}.'],
	},
	WARN_PAGE_LEFT: {
		text: [
			'{componentType} "{component}": the page is at {address} at the end, not at {target}. testurio does not see its requests there.',
			"  Fix: set keepHost in the HttpProtocol of the proxy, or check the address with toHaveURL().",
		],
	},
	WARN_MODULE_FAILED: {
		text: ["{module} failed in {method}(): {reason}."],
	},
	WARN_FILE_NOT_SHOWN: {
		text: ['{module} attached "{name}" in {method}(), and no test case shows it: {path}'],
	},
	WARN_LATE_ERROR: {
		text: ['{componentType} "{component}" had an error {when}, no test case shows it: {reason}'],
	},
	WARN_REPORTER_FAILED: {
		text: ['Reporter "{reporter}" failed in {method}(): {reason}. The result of the run is not affected.'],
	},
} as const;

/** Errors that have their text here */
export type CatalogueCode = keyof typeof ERRORS;

/** Errors that only @testurio/vitest throws. Their texts are in that package. */
export type VitestErrorCode =
	| "ERR_LATE_TEST"
	| "ERR_TEST_OUTSIDE_SCENARIO"
	| "ERR_SCENARIO_SUITE"
	| "ERR_NESTED_DESCRIBE"
	| "ERR_VITEST_VERSION"
	| "ERR_KEPT_ISOLATED"
	| "ERR_KEPT_PARALLEL"
	| "ERR_KEPT_PROCESSES";

/** Warnings that have their text here */
export type CatalogueWarning = keyof typeof WARNINGS;

/** Codes of modules begin with the name of the module: "shell/EXIT" */
export type ModuleCode = `${string}/${string}`;

export type ErrorCode = CatalogueCode | VitestErrorCode | ModuleCode;
export type WarningCode = CatalogueWarning | ModuleCode;
