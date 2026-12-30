# testurio

The core package: scenarios, components, hooks and the HTTP protocol.

```bash
npm install testurio --save-dev
```

<!-- snippet
import { expect, testCase, TestScenario, Client, Server, HttpProtocol } from 'testurio';
import { readFileSync } from 'node:fs';
import { z } from 'zod';

const client = new Client('api', { protocol: new HttpProtocol(), targetAddress: { host: 'localhost', port: 3000 } });
const server = new Server('mock', { protocol: new HttpProtocol(), listenAddress: { host: 'localhost', port: 3000 } });
const getUser = testCase('Get a user', (test) => {
  test.use(client).request('getUser', { method: 'GET', path: '/users/1' });
  test
    .use(server)
    .onRequest('getUser', { method: 'GET', path: '/users/{id}' })
    .mockResponse(() => ({ code: 200, body: {} }));
  test.use(client).onResponse('getUser').assert((res) => res.code === 200);
});
-->

## TestScenario

```typescript
const scenario = new TestScenario({
  name: 'User API',
  components: [server, client],
});

const result = await scenario.run(getUser);
if (!result.passed) process.exitCode = 1;
```

`scenario(options)` does the same as `new TestScenario(options)`.

| Option | Default | Description |
|---|---|---|
| `name` | required | Name for reports |
| `description` | — | Text about the scenario |
| `components` | `[]` | Components for all test cases, in any order |
| `timeout` | `0` | Limit for a test case in ms, also for the steps of `init()` and of `stop()`. `0`: no limit |
| `stopTimeout` | `5000` | Limit for the stop of one component in ms. `0`: no limit |
| `failOnWarnings` | `false` | [Warnings](/guide/errors-and-warnings#warnings) fail the test case |
| `metadata` | — | Further data for the result |

| Method | Description |
|---|---|
| `run(a, b)` | Run test cases at the same time |
| `run([a, b])` | Run test cases one after another |
| `init(fn)` | Steps that run once before all test cases. The hooks of `Server` and `AsyncServer` in it work for every test case |
| `stop(fn)` | Steps that run once after all test cases |
| `addReporter(reporter)` | Add a [reporter](/guide/reporting) |
| `useConsoleReporter({ verbose })` | Print the results to the console |

`run()` returns a `TestResult`. It rejects only for a wrong call: a value that is no test case, or a scenario that is already running. See [Test Lifecycle](/guide/test-lifecycle) for the order of all this.

### TestResult

| Field | Description |
|---|---|
| `passed` | `true` when all test cases have passed |
| `testCases` | Results of the test cases |
| `totalTests`, `passedTests`, `failedTests` | Numbers of test cases |
| `duration`, `startTime`, `endTime` | Times in ms |
| `error`, `stackTrace` | Errors outside of the test cases: start and stop of components, `init()`, `stop()` |
| `warnings` | Warnings about the whole run |
| `summary` | Totals, also of the steps |
| `name`, `metadata` | Taken from the options |

### TestCaseResult

| Field | Description |
|---|---|
| `name`, `testCaseId` | Name, and an id that is new for every run |
| `passed` | `true` when it has passed |
| `status` | `"passed"`, `"failed"` (a check did not pass) or `"broken"` (another error) |
| `error`, `stackTrace` | Text of the first error with its place in the test, then the further errors |
| `failure` | The first error as an object: `code`, `label`, `error`, `step`, `component`, `expected`, `actual`, `sourceLocation`. `code` is an `ErrorCode`, or a `WarningCode` with `failOnWarnings` |
| `warnings` | `{ code, message, details }` of each warning |
| `steps` | Results of the steps: `stepNumber`, `type`, `description`, `componentName`, `messageType`, `status`, `duration`, `error`, `metadata`, `assertions`. `type` is a `StepType` |
| `totalSteps`, `passedSteps`, `failedSteps`, `skippedSteps` | Numbers of steps |
| `duration`, `startTime`, `endTime` | Times in ms |
| `attachments` | Files that components have attached, for example the picture of a [`Browser`](/guide/browser#pictures-and-traces): `name`, `contentType` and the absolute `path` of each. Missing when there are none |
| `testCaseMetadata` | What `.id()`, `.tags()` and the others have set |

## testCase

```typescript
const tc = testCase('Get a user', (test) => {
  const api = test.use(client);
  const mock = test.use(server);

  api.request('getUser', { method: 'GET', path: '/users/1' });
  mock.onRequest('getUser', { method: 'GET', path: '/users/{id}' }).mockResponse(() => ({ code: 200, body: {} }));
  api.onResponse('getUser').assert((res) => res.code === 200);
})
  .id('TC-001')
  .epic('Users')
  .feature('User API')
  .story('Get a user')
  .severity('critical')
  .tags('api', 'smoke')
  .issue('BUG-123')
  .label('owner', 'team-api')
  .description('A user is found by id');
```

The function only declares steps, so it must not be `async`. `test.use(component)` returns the steps of a component. A component that is not in the scenario starts for this test case only.

`.before(fn)` and `.after(fn)` add steps before and after the others. The steps of `.after()` run also when an earlier step has failed.

`severity` is `"blocker"`, `"critical"`, `"normal"`, `"minor"` or `"trivial"`.

## Components

The options and steps of each component are in the guide:

| Component | Works with |
|---|---|
| [`Client`](/guide/components#client) | `HttpProtocol`, `GrpcUnaryProtocol` |
| [`Server`](/guide/components#server) | `HttpProtocol`, `GrpcUnaryProtocol` |
| [`AsyncClient`](/guide/components#asyncclient) | `WebSocketProtocol`, `TcpProtocol`, `GrpcStreamProtocol` |
| [`AsyncServer`](/guide/components#asyncserver) | `WebSocketProtocol`, `TcpProtocol`, `GrpcStreamProtocol` |
| [`Publisher`](/guide/components#publisher) | `KafkaAdapter`, `RabbitMQAdapter`, `RedisPubSubAdapter` |
| [`Subscriber`](/guide/components#subscriber) | `KafkaAdapter`, `RabbitMQAdapter`, `RedisPubSubAdapter` |
| [`DataSource`](/guide/components#datasource) | `RedisAdapter`, `PostgresAdapter`, `MongoAdapter`, `ClickHouseAdapter` |

All except `Publisher` and `Subscriber` have the option `lifetime`: `'scenario'` (default), `'file'` or `'run'`, see [Keep Components Running](/guide/kept-components). The options of an `AsyncClient` with `'file'` or `'run'` have the type `KeptAsyncClientOptions`.

Build a component that is not here, or add steps to one of these, with [`testurio/extend`](/advanced/extend).

## Handlers

`on...()` and `wait...()` return a chain of handlers. They run in the order in which they are written:

| Handler | Where | Description |
|---|---|---|
| `.assert(description?, fn)` | all | Check the message. The function returns `true` or `false`, or uses [`expect()`](/guide/expect) |
| `.transform(description?, fn)` | all except `DataSource` | Change the message for the next handlers |
| `.validate(schema?)` | all except `DataSource` | Check the message against a [schema](/guide/schema-validation) |
| `.timeout(ms)` | waiting steps, `exec()` | Limit for the step. Default: 5000 for `wait...()` |
| `.retry(predicate, options?)` | `request()`, `exec()` | [Run the step again](/guide/polling-and-retry) while the predicate returns `true` |
| `.delay(ms)` | `Server`, `AsyncServer` | Wait before the next handler. `ms` may be a function |
| `.drop()` | `Server`, `AsyncServer`, `Subscriber` | End the handling of the message without an answer |
| `.mockResponse(fn)` | `Server` | Answer the request |
| `.mockEvent(type, fn)` | `AsyncServer` | Answer with an event |
| `.proxy(fn?)` | proxies | Forward the message, changed by `fn` |

See [Hooks](/guide/hooks) and [Matching and Waiting](/guide/matching-and-waiting).

## HttpProtocol

HTTP/1.1 with the server and client of Node.js.

```typescript
interface UserApi {
  getUser: {
    request: { method: 'GET'; path: '/users/{id}' };
    response: { code: 200; body: { id: number; name: string } };
  };
}

// Without types
const loose = new HttpProtocol();

// With types
const typed = new HttpProtocol<UserApi>();

// With types and validation at run time
const validated = new HttpProtocol({
  schema: {
    getUser: {
      request: z.object({ method: z.literal('GET'), path: z.literal('/users/{id}') }),
      response: z.object({ code: z.literal(200), body: z.object({ id: z.number(), name: z.string() }) }),
    },
  },
});
```

| Option | Default | Description |
|---|---|---|
| `schema` | — | Schemas of the operations, see [Schema Validation](/guide/schema-validation) |
| `timeout` | `30000` | Limit for a request with its complete response in ms. `0`: no limit |
| `maxConnections` | `128` | Limit for the open connections of one client |
| `keepHost` | `false` | A proxy sends the `Host` of its caller on, not that of `targetAddress` |

A request is `{ method, path, headers?, query?, body?, timeout? }`, a response `{ code, headers?, body? }`. A handler of a server also gets `params`, the values of the `{name}` parts of the path, and `query` as an object of texts, with [numbers and booleans](/guide/type-safety#query-in-a-hook) where the schema says so. `timeout` is the limit for this one request, see [Type Safety](/guide/type-safety#timeout-of-one-request).

The address is `{ host, port }`. A `path` in it is refused, because paths belong in the requests and routes.

### Bodies

A client sends these bodies in a request, a mock in its answer. A `Content-Type` that you set is sent as it is.

| Body | `Content-Type` without your own | Arrives as |
|---|---|---|
| Object, list, text, number, `true`, `null` | `application/json` | the value |
| Text with a `Content-Type` of your own that is not JSON | | text, or `Uint8Array` when the type is not one of a text |
| `FormData` | `multipart/form-data` with its boundary | `Uint8Array` |
| `URLSearchParams` | `application/x-www-form-urlencoded;charset=UTF-8` | text |
| `Blob`, `File` | its `type`, else `application/octet-stream` | what the type says |
| `ReadableStream` | `application/octet-stream` | `Uint8Array` |
| `Buffer`, `Uint8Array` and other typed arrays, `ArrayBuffer`, `DataView` | `application/octet-stream` | `Uint8Array` |
| A body without any bytes, for example an empty `URLSearchParams` | as above | `undefined` |

- The service type says what is sent. Handlers get the type that arrives: for `body: FormData` a handler of the server has `body: Uint8Array`. For a `Blob` or a `ReadableStream` it is `unknown`, because the `Content-Type` decides. The type also has `undefined` where the body can be empty, as for `URLSearchParams`.
- `proxy()` returns the message as it arrived, or as a client or a mock writes it: `proxy((request) => ({ ...request, body: form }))`.
- Leave the `Content-Type` of a `FormData` out. Without the boundary nobody can read the parts.
- A `ReadableStream` is read to its end before the message is sent. The time limit of the request holds for this too.
- A stream can be read only once, so its bytes are kept: each attempt of [`retry()`](/guide/polling-and-retry) sends the same ones. A stream that something else has read is the error [`ERR_ENCODE`](/api/errors#err_encode).
- A stream is cancelled when its request ends before all of it has been read. Another request with this stream is `ERR_ENCODE`. A mock whose stream never ends gives the warning [`WARN_OPEN_STREAM`](/api/errors#warn_open_stream).
- A `Map`, a `Set` and other objects that JSON would turn into `{}` are the error `ERR_ENCODE` too. Its text says what to write instead. Classes with `toJSON()` or with fields of their own are sent as before.
- Reports show the entries of a form, with [secret fields hidden](/guide/errors-and-warnings#secrets-are-hidden), and the name, type and size of a file. They never read a stream or a file.

## TLS

`tls` of a component switches TLS on. All values are PEM text:

```typescript
const secureServer = new Server('mock', {
  protocol: new HttpProtocol(),
  listenAddress: { host: 'localhost', port: 8443 },
  tls: { cert: readFileSync('server.crt', 'utf8'), key: readFileSync('server.key', 'utf8') },
});

const secureClient = new Client('api', {
  protocol: new HttpProtocol(),
  targetAddress: { host: 'localhost', port: 8443 },
  tls: { ca: readFileSync('ca.crt', 'utf8') },
});
```

| Option | Default | Description |
|---|---|---|
| `enabled` | `true` | `false` switches TLS off |
| `ca` | — | Certificate authorities that are trusted |
| `cert`, `key` | — | Own certificate and its key. A server needs them |
| `insecureSkipVerify` | `false` | Accept every certificate. For tests only |
| `serverName` | host of the address | Name for SNI and for the check of the certificate |

Without `ca` a client trusts the authorities that Node.js trusts. A server with `ca` asks its clients for a certificate.

A proxy uses `tls` for its clients and `targetTls` for its backend. Without `targetTls` it uses `tls` for both.

## Errors

Every error is a `TesturioError` with a stable `code`, `details` and, if there is one, the original error as `cause`. All codes are in the [error reference](/api/errors).

| Class | Meaning | Further fields |
|---|---|---|
| `UsageError` | The test or the configuration is wrong | |
| `TransportError` | Network, broker or process | |
| `TimeoutError` | A limit was reached | |
| `RetryTimeoutError` | `.retry()` reached its limit | `attempts`, `elapsedMs`, `lastResult`, `lastError` |
| `AssertionFailedError` | `.assert()` did not pass | `expected`, `actual`, `sourceLocation` |
| `ExpectAssertionError` | `expect()` did not pass | `operator`, `diff`, `description` |
| `ValidationError` | A message does not match its schema | `componentName`, `operationId`, `direction` |
| `CodecError` | A codec failed | `codecName`, `operation`, `data` |

## Other Exports

| Export | Description |
|---|---|
| `expect` | [Assertions](/guide/expect) |
| `stopKept(lifetime?)` | Stop the components that [keep running](/guide/kept-components). Resolves with their errors, a `TesturioError[]` |
| `JsonCodec`, `defaultJsonCodec` | [JSON codec](/advanced/custom-codec) |
| `ConsoleReporter`, `JsonReporter`, `SilentReporter`, `CompositeReporter` | [Reporters](/guide/reporting) |
| `HookMessage`, `MQAdapters` | Types for [messages of a hook](/guide/type-safety#types-for-variables-and-functions) and for [own adapters](/advanced/custom-adapter#types) |
| `BaseProtocol`, `BaseSyncProtocol`, `BaseAsyncProtocol`, `toRequestResult` | For [your own protocols](/advanced/custom-protocol) |
