# Errors and Warnings

Every error has a stable `code`, the values of its text in `details` and, if there is one, the original error in `cause`. Compare the code: the texts may change between versions. A comparison with a code that does not exist does not compile.

<!-- snippet
import { Client, HttpProtocol, TestScenario, testCase } from 'testurio';

const client = new Client('api', { protocol: new HttpProtocol(), targetAddress: { host: 'localhost', port: 3000 } });
const scenario = new TestScenario({ name: 'Users', components: [client] });
const tc = testCase('get a user', () => {});
-->

```typescript
const result = await scenario.run(tc);
if (!result.passed) process.exitCode = 1;
const failure = result.testCases[0].failure;

if (failure?.code === 'ERR_WAIT_TIMEOUT') {
  console.log(failure.component, failure.step, failure.error);
}
```

The classes are in the [core reference](/api/core#errors). [Errors and Warnings](/guide/errors-and-warnings) in the guide shows how to work with them.

A line of a text is left out when its values are missing.

## Definition and usage

### ERR_INVALID_OPTION

An option of a component, protocol, adapter, codec, reporter or scenario is missing, has the wrong type or range, or contradicts another one. Thrown by the constructor. For the options of `publish()` and the entries of `publishBatch()` it is thrown while the test runs, and nothing is sent.

```text
Invalid option "{path}" for {owner}: expected {expected}, received {received}.
  Fix: {hint}
```

Class `UsageError`, thrown when the test is defined.

### ERR_INVALID_ARGUMENT

An argument of a step, hook or helper is missing or has the wrong type: a predicate that is no function, an empty topic, an exec() without callback, a NaN timeout, run(undefined). While the test runs: the payload `undefined` of publish(), and an own adapter that does not [pass on the names of a pattern](/advanced/custom-adapter#an-adapter-around-another-one).

```text
{method}() of {owner}: argument "{argument}" must be {expected}, received {received}.
  Fix: {hint}
```

Class `UsageError`, thrown when the test is defined.

### ERR_DUPLICATE_COMPONENT

Two different component objects with one name are visible to a test case: both in `components`, or use() of a second object. Or `components` has one component twice, also with and without the steps of [`withSteps()`](/advanced/extend#more-steps-on-a-component). Then the text is `The same component is listed twice`, and the fix is to list it once.

```text
Two different components are named "{name}" ({typeA} and {typeB}).
  Fix: give every component its own name, or pass the same object to use().
```

Class `UsageError`, thrown when the test is defined.

### ERR_EVENT_TWICE

A component made with `testurio/extend` uses two events with one name, usually because event() is called inside of steps(), which runs for every test case.

```text
{componentType} "{component}" has two events "{event}", and a hook for one never gets the other.
  Fix: call event("{event}") once, outside of steps(), and use of() for its names.
```

Class `UsageError`, thrown when the test is defined.

### ERR_ASYNC_BUILDER

The function given to testCase(), before(), after(), init() or stop() is async or returns a promise.

```text
The function given to {method}("{name}") returned a promise. Steps are declared synchronously; an await inside it runs before any step does.
  Fix: remove async, and do asynchronous work in a step, for example dataSource.exec("seed", async (client) => ...).
```

Class `UsageError`, thrown when the test is defined.

### ERR_SCENARIO_RUNNING

run() of a scenario that is already running, in parallel or from inside one of its own steps, hooks or reporters. run() rejects and the first run is not disturbed.

```text
Scenario "{scenario}" is already running{nested}.
  Fix: await the first run(), or pass all test cases to one call: run(a, b) runs them in parallel, run([a, b]) one after another.
```

Class `UsageError`, thrown when the test is defined.

### ERR_COMPONENT_IN_USE

A component, or an adapter object, belongs to a scenario that is running at the same time.

```text
{componentType} "{component}" of scenario "{scenario}" is in use by scenario "{otherScenario}", which is still running.
  Fix: create one component for each scenario, or run the scenarios one after another.
```

Class `UsageError`, thrown when the scenario starts.

### ERR_STEP_ADDED_LATE

A step or hook is declared through a captured builder after the test case was built, usually inside a handler.

```text
{method}("{operation}") was called while test case "{testCase}" was already running. Steps can only be declared inside the function given to testCase(), before() and after().
  Fix: move the call out of the handler.
```

Class `UsageError`, thrown while the test runs.

### ERR_HOOK_OUTSIDE_TEST_CASE

A Subscriber hook or wait in init() or stop().

```text
Subscriber "{component}": {method}("{topic}") is declared in {phase}(). Hooks of a Subscriber must be registered inside testCase() bodies.
  Fix: move it into the function given to testCase(), before() or after().
```

Class `UsageError`, thrown when the test is defined.

### ERR_RESPONSE_WITHOUT_REQUEST

onResponse() or waitResponse() without an earlier request() of the same operation (and traceId) in the test case. Found when the test case is built.

```text
Client "{component}": {method}("{operation}"{traceId}) has no request before it. Requests declared so far: {declared}.
  Fix: call request("{operation}", ...) before it, or correct the name.
```

Class `UsageError`, thrown when the test is defined.

### ERR_HANDLER_AFTER_ANSWER

A handler is added after mockResponse(), mockEvent() or drop() in the same chain; it could never run.

```text
{componentType} "{component}": {handler}() after {answer}() in {hook}("{operation}") would never run.
  Fix: put {handler}() before {answer}().
```

Class `UsageError`, thrown when the test is defined.

### ERR_MODULE_CONTRACT

A component made with `testurio/extend` of a testurio version that this version cannot run. Its package has its own copy of testurio.

```text
{componentType} "{component}" was made for another version of testurio: by {madeBy} with contract {contract}, this is {version} with contract {known}.
  Fix: install a version of the module for this testurio.
```

Class `UsageError`, thrown when the scenario or the test is defined.

### ERR_OTHER_COPY

A `Client`, `Server` or other component of testurio that comes from another installed version, for example one that a package has made with its own copy. Such a component runs only in its own version. Look for a second version with `npm ls testurio`.

```text
{componentType} "{component}" comes from testurio {madeBy}, but testurio {version} runs this scenario.
  Fix: install one version of testurio, or let the module take the component as an argument.
```

Class `UsageError`, thrown when the scenario or the test is defined.

### ERR_OVERLAPPING_MOCK

Two running test cases declare hooks on one Server or AsyncServer that match the same message. Found at registration when both answer and neither has a matcher, otherwise when the message arrives. Both test cases fail.

```text
Test cases "{testCaseA}" and "{testCaseB}" run in parallel and both handle {kind} "{operation}" on {componentType} "{component}". The message cannot be assigned to one of them.
  Fix: give each hook a matcher that only its own message passes, use one server for each test case, or run them one after another: run([a, b]).
```

Class `UsageError`, thrown while the test runs.

### ERR_UNKNOWN_OPERATION

An HTTP hook without method and path whose name is in no schema; a name that is not in the schema of the protocol.

```text
{componentType} "{component}": unknown operation "{operation}". {reason}
  Known operations: {known}
  Fix: {hint}
```

Class `UsageError`, thrown when the test is defined.

### ERR_INVALID_ROUTE

A method that is no HTTP token or a path that is no valid template (no leading slash, open brace, repeated parameter).

```text
Server "{component}": invalid route "{method} {path}" for "{operation}": {reason}.
  Fix: write the path as /users/{id}.
```

Class `UsageError`, thrown when the test is defined.

### ERR_INVALID_SCHEMA

The schema option is no object of entries, or an entry has no parse() function.

```text
Invalid schema for {owner}: "{path}" has no parse() function, received {received}.
  Fix: pass schema objects (for example zod). Paths of .proto files belong to the option protoPath.
```

Class `UsageError`, thrown when the test is defined.

### ERR_INVALID_TLS

cert, key or ca is no PEM text, looks like a file path, does not match, or is missing for an enabled server.

```text
{componentType} "{component}": option "tls.{field}" {reason}.
  Fix: pass the PEM text, for example readFileSync("server.crt", "utf8").
```

Class `UsageError`, thrown when the scenario starts.

### ERR_PROXY_LOOP

targetAddress of a proxy is its own listenAddress, or the proxies of a scenario form a ring. Checked again when a `targetAddress` function returns.

```text
Proxy "{component}" would send its traffic back to itself: {ring}.
  Fix: set targetAddress to the real backend.
```

Class `UsageError`, thrown when the scenario starts.

### ERR_KEPT_TARGET

An `AsyncClient` keeps its connection, but the server it connects to, directly or through proxies, stops earlier.

```text
{componentType} "{component}" has lifetime "{lifetime}", but {targetType} "{target}" ({address}), to which it connects, has lifetime "{targetLifetime}". The connection would end with each {targetLifetime}.
  Fix: use the same lifetime for both.
```

Class `UsageError`, thrown when the scenario starts.

## Life cycle

### ERR_INIT_FAILED

A step or hook of init() fails, or init() throws. Components are stopped, all test cases are reported as broken.

```text
init() of scenario "{scenario}" failed in {step}: {reason}
```

Class `TesturioError`, thrown when the scenario starts.

### ERR_COMPONENT_START

A component does not start: port in use, address not found, broker or database not reachable, component in the wrong state.

```text
{componentType} "{component}" could not start on {address}: {reason}.
  Fix: {hint}
```

Class `TransportError`, thrown when the scenario starts.

### ERR_COMPONENT_STOP

A component or adapter does not stop within stopTimeout, or its stop fails. The run fails, the others are still stopped.

```text
{componentType} "{component}" did not stop cleanly: {reason}.
```

Class `TesturioError`, thrown while the test runs.

### ERR_CLEANUP_FAILED

A step of stop() fails, or stop() throws.

```text
stop() of scenario "{scenario}" failed in {step}: {reason}
```

Class `TesturioError`, thrown while the test runs.

### ERR_TEST_TIMEOUT

The time limit TestScenarioConfig.timeout of a test case, or of its after() steps, has passed.

```text
Test case "{testCase}" did not finish within {timeout} ms. It was in {step} for {elapsed} ms.
  Waiting for: {pending}
```

Class `TimeoutError`, thrown while the test runs.

### ERR_TEST_CASE_ENDED

A component made with `testurio/extend` goes on after the end of its test case, or `signal` has ended its work.

```text
{componentType} "{component}": signal was aborted at the end of {subject}.
  Fix: stop this work when signal is aborted.
```

Class `UsageError`, thrown while the test runs.

### ERR_NOT_STARTED

A step or getClient() on a component that is not started or already stopped.

```text
{componentType} "{component}" is not started (state: {state}), {method}() needs a running component.
  Fix: list it in components of the scenario, or call use() inside the test case.
```

Class `UsageError`, thrown while the test runs.

### ERR_INTERNAL

A state that no user action can cause, for example an unknown step type or a hook without its step.

```text
Internal error in {owner}: {reason}. Please report it with the test that caused it.
```

Class `TesturioError`, thrown while the test runs.

## Connections and requests

### ERR_CONNECT

A client cannot connect, or the server refuses the handshake.

```text
{componentType} "{component}" could not connect to {address}: {reason}.
  Fix: {hint}
```

Class `TransportError`, thrown while the test runs.

### ERR_CONNECT_TIMEOUT

No connection within the timeout of the protocol, including the TLS handshake.

```text
{componentType} "{component}" got no connection to {address} within {timeout} ms.
  Fix: check host, port and firewall, or raise the option "timeout" of the protocol.
```

Class `TimeoutError`, thrown while the test runs.

### ERR_TLS_VERIFY

The certificate of the peer is not trusted, or the peer speaks no TLS.

```text
{componentType} "{component}" does not trust the certificate of {address}: {reason}.
  Fix: pass the certificate authority as tls.ca, or set tls.insecureSkipVerify: true for a test server.
```

Class `TransportError`, thrown while the test runs.

### ERR_NOT_CONNECTED

sendMessage(), a wait or a server action on a connection that was never opened or has ended.

```text
{componentType} "{component}" is not connected, {method}("{operation}") needs an open connection{ending}.
  Fix: call connect() before it, or set autoConnect: true.
```

Class `UsageError`, thrown while the test runs.

### ERR_ALREADY_CONNECTED

connect() on an AsyncClient that has an open connection, in the same or in a parallel test case.

```text
AsyncClient "{component}" is already connected{owner}.
  Fix: call disconnect() first, or use one client for each connection.
```

Class `UsageError`, thrown while the test runs.

### ERR_CONNECTION_CLOSED

The connection ends while a step waits, or ends with an error nobody expects.

```text
Connection closed while waiting for {awaited} on {componentType} "{component}": {reason}
  Arrived before: {arrived}
```

Class `TransportError`, thrown while the test runs.

### ERR_REQUEST_FAILED

A request gets no response: refused, reset, broken body; for gRPC a status other than OK that no hook takes.

```text
{componentType} "{component}": request "{operation}" to {address} failed: {reason}.
```

Class `TransportError`, thrown while the test runs.

### ERR_REQUEST_TIMEOUT

No complete response within the request timeout.

```text
{componentType} "{component}": no response to "{operation}" from {address} within {timeout} ms{progress}.
```

Class `TimeoutError`, thrown while the test runs.

### ERR_UPSTREAM

A proxy cannot reach its backend or gets a broken answer. The client gets 502, on a timeout 504 (gRPC UNAVAILABLE or DEADLINE_EXCEEDED), and the test case fails.

```text
Proxy "{component}": backend {address} failed for "{operation}": {reason}.
```

Class `TransportError`, thrown while the test runs.

## Waiting

### ERR_WAIT_TIMEOUT

A wait step, or an onResponse(), gets nothing in time.

```text
Timeout after {timeout}ms: {componentType} "{component}" waited for {awaited}.
  Arrived instead: {arrived}
  Nearest hook: {nearest}
  Fix: {hint}
```

Class `TimeoutError`, thrown while the test runs.

### ERR_STRICT_ORDER

The message arrived before its wait step began, and the step has [`strictOrder: true`](/guide/matching-and-waiting#strict-order).

```text
Strict ordering violation: {awaited} arrived {elapsed} ms before {method}() of {componentType} "{component}" started, and the step has strictOrder: true.
  Fix: {hint}
```

Class `UsageError`, thrown while the test runs.

### ERR_ACTION_TIMEOUT

A step of a component made with `testurio/extend` runs longer than its timeout().

```text
Timeout after {timeout}ms: {componentType} "{component}" did not end {method}.
```

Class `TimeoutError`, thrown while the test runs.

### ERR_STEP_TIMEOUT

exec() of a DataSource, or run() of a [`Browser`](/guide/browser), takes longer than its timeout().

```text
Step timeout after {timeout}ms: {componentType} "{component}" {method}("{description}"){attempts}.
```

Class `TimeoutError`, thrown while the test runs.

### ERR_RETRY_TIMEOUT

retry() still asks for another attempt at its time limit.

```text
Retry exhausted after {elapsed}ms / {attempts} attempt(s) for {target}.
  last result: {lastResult}
  last error: {lastError}
```

Class `RetryTimeoutError`, thrown while the test runs.

## Checks in the test

### ERR_NO_MATCHER

A check of a [page](/guide/browser#checks) ends after `expect()`, so nothing is checked.

```text
The check {description} checks nothing: expect() was called without a matcher.
  Fix: call one, for example {example}
```

Class `UsageError`, thrown while the test runs.

### ERR_ASSERTION

The predicate of assert() returns, or resolves to, a falsy value other than undefined.

```text
Assertion failed: {description}
  The predicate returned {returned}.
  Received: {actual}
```

Class `AssertionFailedError`, thrown while the test runs.

### ERR_EXPECT

A matcher of expect() fails.

```text
Assertion failed: {description}
  at {sourceLocation}

  Expected: {operator} {expected}
  Received: {actual}

  Diff: {diff}
```

Class `ExpectAssertionError`, thrown while the test runs.

### ERR_MATCHER_TYPE

A matcher is used on a value it cannot check: toMatch() on a number, toHaveLength() on null.

```text
Assertion failed: {operator} needs {needed}, received {type}
  at {sourceLocation}
  Received: {actual}
```

Class `ExpectAssertionError`, thrown while the test runs.

### ERR_VALIDATION

A payload does not pass its schema: automatic, or by validate(). For a message queue the text names the pattern when its schema was used.

```text
{kind} failed: {direction} "{operation}" ({schemaOf}) of {componentType} "{component}" does not match its schema.
  {issues}
  Received: {actual}
```

Class `ValidationError`, thrown while the test runs.

### ERR_NO_SCHEMA

validate() without argument and no schema is registered for the operation.

```text
No schema registered for {direction} "{operation}" of {componentType} "{component}", validate() needs one.
  Fix: pass it to validate(schema) or to the schema option of the protocol. Registered: {known}
```

Class `ValidationError`, thrown while the test runs.

### ERR_HANDLER_THREW

A function of the user throws or rejects: predicate, transform, mock, payload factory, exec callback, connect factory. An assertion error of another library is kept as it is and only gets the place.

```text
{reason}
  Thrown by: {function} of {componentType} "{component}" ({errorName})
  The answer was: {answer}
```

Class `TesturioError`, thrown while the test runs.

### ERR_MATCHER_THREW

The matcher option of a hook throws. The hook counts as not matching; the error is reported when the test case fails or at its end.

```text
The matcher of {hook}("{operation}") on {componentType} "{component}" threw {errorName}: {reason}
  Received: {actual}
```

Class `TesturioError`, thrown while the test runs.

### ERR_INVALID_ANSWER

A mock returns something that cannot be sent: nothing, a status outside 100 to 599, a circular body, a body for 204. The client gets 500 and the test case fails.

Also a `transform()` of a server or proxy that returns nothing. A message then goes on unchanged, and the test case fails.

```text
{componentType} "{component}": {method}() of "{operation}" returned {received}, expected {expected}.
```

Class `UsageError`, thrown while the test runs.

## Messages and codecs

### ERR_ENCODE

A payload cannot be encoded: circular, BigInt, codec returns undefined, codec throws. In an HTTP body also a `Map`, a `Set` or another object that JSON would turn into `{}`, and a [stream](/api/core#bodies) that has been read already.

```text
Failed to encode "{operation}" with {codec} codec on {componentType} "{component}": {reason}
  Value: {actual}
  Fix: {hint}
```

Class `CodecError`, thrown while the test runs.

### ERR_DECODE

Received bytes cannot be decoded. Later messages still arrive. Also a message that is not in the form of `envelope: true` of [Redis](/api/adapter-redis#keys-and-headers).

```text
Failed to decode a message with {codec} codec on {componentType} "{component}": {reason}
  Received: {actual}
```

Class `CodecError`, thrown while the test runs.

### ERR_MESSAGE_ENVELOPE

A decoded message is no object with a string `type`.

```text
{componentType} "{component}" received a message without a type from codec "{codec}".
  Expected: { type: string, payload: unknown }
  Received: {actual}
  Fix: use a codec whose decode() returns that shape.
```

Class `CodecError`, thrown while the test runs.

### ERR_CODEC_BINDING

ProtobufCodec: no binding for the key, a binding without match or type, a proto file or type that does not exist.

```text
ProtobufCodec: {reason}
  Bindings: {bindings}
```

Class `CodecError`, thrown when the test is defined.

### ERR_FRAME_TOO_LARGE

A TCP or WebSocket message is larger than maxLength, or larger than the length field can express.

```text
{componentType} "{component}": message of {size} bytes is larger than {limit} bytes ({limitName}).
  Fix: raise {limitName}, or check delimiter and lengthFieldLength on both sides.
```

Class `TransportError`, thrown while the test runs.

### ERR_FRAME_INCOMPLETE

A TCP connection ends in the middle of a message.

```text
{componentType} "{component}": the connection ended with an incomplete message ({received} bytes{expected}).
  Received: {actual}
```

Class `TransportError`, thrown while the test runs.

### ERR_NAME_UNKNOWN

A step of a component made with `testurio/extend` uses the name of a connection, or of something like it, that no hook or wait gives.

```text
{componentType} "{component}": no event has the name "{name}". Names: {names}.
  Fix: correct the name, or declare the step that gives it.
```

Class `UsageError`, thrown while the test runs.

### ERR_LINK_UNKNOWN

An action or wait names a linkId that no hook declares (found when the test case is built) or that no connection has yet.

```text
AsyncServer "{component}": no connection is linked as "{linkId}". Links: {links}.
  Fix: declare onConnection("{linkId}") or waitConnection("{linkId}") before this step.
```

Class `UsageError`, thrown while the test runs.

### ERR_LINK_DUPLICATE

A second connection takes a linkId that an open connection of the test case holds.

```text
AsyncServer "{component}": two open connections match the link "{linkId}".
  Fix: use one linkId for each connection and tell them apart with a matcher.
```

Class `UsageError`, thrown while the test runs.

## gRPC

### ERR_PROTO_LOAD

A .proto file is missing, has a syntax error, or none was given.

```text
{owner}: cannot load {file}: {reason}.
  Fix: check protoPath; imports are searched relative to {dirs}.
```

Class `UsageError`, thrown when the scenario starts.

### ERR_GRPC_NAME

serviceName, methodName or the operation of a request is not in the .proto files, is missing, is ambiguous, or has another stream shape.

```text
{owner}: {kind} "{name}" {reason}. Available: {known}.
```

Class `UsageError`, thrown when the scenario starts.

### ERR_GRPC_MESSAGE

A gRPC request or mock answer is not { payload, metadata? }, or a field has the wrong type.

```text
{componentType} "{component}": "{operation}" needs {expected}, received {received}.
  Fix: {hint}
```

Class `UsageError`, thrown while the test runs.

## Message queues

### ERR_PUBLISH

A publish or one entry of publishBatch() is refused by the broker, gets no answer, or names a partition that does not exist.

```text
Publisher "{component}": publishing to "{topic}" failed: {reason}{entries}.
```

Class `TransportError`, thrown while the test runs.

### ERR_SUBSCRIBE

A subscription is refused: topic not allowed, exchange missing, adapter closed.

```text
Subscriber "{component}" could not subscribe to {topics}: {reason}.
  Fix: {hint}
```

Class `TransportError`, thrown while the test runs.

### ERR_JOIN_TIMEOUT

A Kafka consumer does not join its group in time.

```text
Subscriber "{component}": consumer group "{groupId}" was not joined within {timeout} ms for {topics}.
  Fix: raise groupJoinTimeoutMs, or lower group.initial.rebalance.delay.ms on the test broker.
```

Class `ConsumerJoinTimeoutError`, thrown while the test runs.

## Vitest

Codes of the package [`@testurio/vitest`](/api/vitest).

### ERR_LATE_TEST

`test()`, `test.describe()`, `scenarioTest()` or `scenarioTests()` of `@testurio/vitest` is called when the tests run already, for example inside of a test or in a promise that nobody awaits.

```text
{method}("{name}") was called after its file was loaded, so it cannot run.
  Fix: call it directly in the file or in a describe(), and await what comes before it.
```

Class `UsageError`, thrown while the test runs.

### ERR_TEST_OUTSIDE_SCENARIO

`test()` or `test.describe()` stands in a `describe()` that does not hold the `scenarioTest()` call it comes from.

```text
{method}("{name}") is outside of {suite}, where its scenarioTest() was called.
  Fix: move the test there, or call scenarioTest() in this describe().
```

Class `UsageError`, thrown when the test is defined.

### ERR_SCENARIO_SUITE

Two scenarios are declared in the same `describe()`, or both directly in one file.

```text
Scenario "{scenario}" is in the same describe() as scenario "{otherScenario}".
  Fix: give each its own describe().
```

Class `UsageError`, thrown when the test is defined.

### ERR_NESTED_DESCRIBE

A `describe()` or `test.describe()` stands inside of a `test.describe()`.

```text
"{name}" is inside of test.describe("{outer}").
  Fix: put it beside it.
```

Class `UsageError`, thrown when the test is defined.

### ERR_VITEST_VERSION

`@testurio/vitest` is used with a version of Vitest that it does not support.

```text
@testurio/vitest needs Vitest 5.1.2 or later of version 5, found {found}.
  Fix: install vitest@5
```

Class `UsageError`, thrown when the package is loaded.

### ERR_KEPT_ISOLATED

A component is to run for all test files, but Vitest gives each file its own process.

```text
{componentType} "{component}" has lifetime "run", but each test file runs in its own process, so it would start again for each file.
  Fix: {fix}, or use lifetime: "file".
    {parallelism}
    {isolation}
    {pool}
```

The fix is [`testurio run`](/guide/kept-components#testurio-run), or `fileParallelism: false` and `isolate: false` in `vitest.config.ts`. `testurio run` needs a setting only when the config has `isolate: true` or the lifetime comes from a variable. The pools `vmForks` and `vmThreads` also need `pool: "forks"`.

Class `UsageError`, thrown when the scenario starts.

### ERR_KEPT_PARALLEL

A component is to run for all test files, but the files run at the same time.

```text
{componentType} "{component}" has lifetime "run", but test files run at the same time, each in its own process.
  Fix: {fix}, or use lifetime: "file".
    {parallelism}
    {isolation}
    {pool}
```

The fix is `--no-parallel` for `testurio run`, and the same lines as above for Vitest.

Class `UsageError`, thrown when the scenario starts.

### ERR_KEPT_PROCESSES

A component is to run for all test files, but Vitest needs several processes for them. Found by [`TesturioReporter`](/api/vitest#testurioreporter).

```text
{componentType} "{component}" has lifetime "run", but the test files of this run need more than one process: they are in several projects with `isolate: false`, or have different environments.
  Fix: put the files that use it in one project with one environment, or use lifetime: "file".
```

Class `UsageError`, thrown when the scenario starts.

## Command line

### CLI_CONFIG

No config file, a config path that does not exist, or invalid content.

```text
{file}: {reason}
  Fix: run "testurio init" to create a config, or pass --config <path>.
```

Class `CliError`, exit code `1`.

### CLI_INPUT

An input does not exist, has an unknown extension, or the directory holds no specification.

```text
Cannot read input "{input}": {reason}. Supported: .yaml, .yml, .json (OpenAPI), .proto (gRPC).
```

Class `CliError`, exit code `1`.

### CLI_PARSE

A specification has a syntax error or an import that does not exist.

```text
Failed to parse {language} at {file}:{line}:{column}
  {reason}
```

Class `CliError`, exit code `1`.

### CLI_INVALID_SPEC

The file is no OpenAPI document or breaks its rules, also a path parameter that is not declared.

```text
Invalid OpenAPI spec.
  Input: {file}

  {issues}
```

Class `CliError`, exit code `1`.

### CLI_NAME_CONFLICT

Two operations get one id, or two generated constants one name that cannot be resolved.

```text
"{name}" is generated twice in {file}: from {first} and from {second}.
  {reason}
  Fix: rename one of them, add an explicit operationId, or generate the packages into separate files.
```

Class `CliError`, exit code `1`.

### CLI_OUTPUT

The output is a folder or cannot be written, two inputs write one output file, or `--output` is an existing file for several inputs.

```text
Cannot write {output}: {reason}.
```

Class `CliError`, exit code `1`.

### CLI_RUN

`testurio run` cannot start the tests: a package is missing, or a flag or an option of Vitest is wrong. Or no test has run, because of `-t` or `--tagsFilter`.

```text
testurio run needs @testurio/vitest and vitest.
  Fix: pnpm add -D @testurio/vitest vitest
```

```text
No test matches -t "Usres > Get user". Fix: names are joined with " > ", as in the output. --pass-with-no-tests accepts an empty run.
```

Class `CliError`, exit code `1`.

## Warnings

### WARN_UNUSED_HOOK

A mock or on...() hook of a test case never fired.

```text
{componentType} "{component}": {hook}("{operation}") was never called.
  Arrived instead: {arrived}
```

Reported while the test runs.

### WARN_UNEXPECTED_MESSAGE

A request or message reached a component and no hook matched it. A proxy that forwards it does not warn. For a `Subscriber`: a wait step accepts the message, but [has one already](/examples/message-queues#exactly-one-message).

```text
{componentType} "{component}": {count} unexpected {kind} "{operation}"{answer}.
  Nearest hook: {nearest}
```

Reported while the test runs.

### WARN_UNREACHABLE_MOCK

A second mock of one test case for the same route or type, while the first has no matcher: it can never answer.

```text
{componentType} "{component}": the mock for "{operation}" in step {second} can never answer, step {first} answers every call.
  Fix: give both a matcher, or return different answers from one mock.
```

Reported when the test is defined.

### WARN_OPEN_STREAM

A mock or a `transform()` of a proxy returned a `ReadableStream` that was still open when the client closed the connection, or when the test case ended.

```text
{componentType} "{component}": the body of the answer to "{operation}" is a stream that did not end in time, so nobody got the answer.
  Fix: close the stream. A body is sent when all of it has been read.
```

Reported at the end of the test case.

### WARN_NO_STEPS

A test case without steps, or run() without test cases.

```text
{subject} has no {missing}, nothing was tested.
```

Reported when the test is defined.

### WARN_DUPLICATE_TEST_NAME

Two test cases of one run() have the same name.

```text
{count} test cases are named "{testCase}"; reports cannot tell them apart.
```

Reported when the test is defined.

### WARN_NO_RECEIVER

broadcast() reaches no connection, or a published message no subscriber of Redis Pub/Sub or no queue of RabbitMQ.

```text
{componentType} "{component}": {method}("{operation}") reached nobody.
```

Reported while the test runs.

### WARN_UNKNOWN_FIELD

A gRPC message has fields that are not in the .proto file.

```text
{componentType} "{component}": "{operation}" has fields that {message} does not know: {fields}. They are not sent.
```

Reported while the test runs.

### WARN_KEPT_RECONNECTED

An `AsyncClient` with a `lifetime` lost its connection between two test cases.

```text
{componentType} "{component}" keeps its connection, but it had ended ({reason}). A new connection was opened.
  What belonged to the old one is gone: login, subscriptions.
```

Reported while the test runs.

### WARN_PAGE_ERROR

The page of a [`Browser`](/guide/browser) threw an error, and no `onPageError()` took it.

```text
{componentType} "{component}": the page threw {errorName}: {reason}
```

Reported at the end of the test case. One of `init()` or `stop()` is a warning of the scenario.

### WARN_UNEXPECTED_DIALOG

The page opened a dialog, and no `onDialog()` took it. It is dismissed; the question before a page is left is accepted.

```text
{componentType} "{component}": no onDialog() took the {kind} "{text}", so it was {answer}.
  Fix: answer it with onDialog() before the step that opens it.
```

Reported at the end of the test case. One of `init()` or `stop()` is a warning of the scenario.

### WARN_PAGE_CONNECTION

A WebSocket of the page was refused, or an event stream got no answer within 800 ms. A proxy [cannot send an event stream on](/guide/limits#http).

```text
{componentType} "{component}": the {kind} {address} of the page does not work: {reason}.
```

Reported at the end of the test case. One of `init()` or `stop()` is a warning of the scenario.

### WARN_PAGE_LEFT

At the end the page is at another address than `targetAddress`, for example after a redirect that leads around the proxy.

```text
{componentType} "{component}": the page is at {address} at the end, not at {target}. testurio does not see its requests there.
  Fix: set keepHost in the HttpProtocol of the proxy, or check the address with toHaveURL().
```

Reported at the end of the test case. One of `init()` or `stop()` is a warning of the scenario.

### WARN_MODULE_FAILED

A component could not do its work at the end of `init()`, of a test case or of `stop()`, for example make a screenshot, or it attached a file that is not there. Work that a step has started did not end with the test case, or failed after the step had failed. The failure of the test stays the error of the result. After `init()` the first such error breaks the test cases with [`ERR_INIT_FAILED`](#err_init_failed), and only the others are this warning.

```text
{module} failed in {method}(): {reason}.
```

Reported at the end of the test case, of `init()` or of `stop()`.

### WARN_FILE_NOT_SHOWN

A component attached a file after an `init()` that passed. The file belongs to no test case, so only this warning tells its path. It does not count for `failOnWarnings`.

```text
{module} attached "{name}" in {method}(), and no test case shows it: {path}
```

Reported at the end of the run.

### WARN_LATE_ERROR

A component had an error after the end of the test case that it belongs to, or while no test case ran.

```text
{componentType} "{component}" had an error {when}, no test case shows it: {reason}
```

Reported at the end of the run.

### WARN_REPORTER_FAILED

A method of a reporter throws or rejects, or takes longer than 10 s. The reporter `runner` is the test runner that drives the scenario.

```text
Reporter "{reporter}" failed in {method}(): {reason}. The result of the run is not affected.
```

Reported while the test runs.
