# Errors and Warnings

A run never throws because of a failed test. It returns a [result](/guide/test-lifecycle#results) with the error, its code and the step where it happened. `run()` rejects only when it is called in a wrong way, for example while the scenario is running.

The [error reference](/api/errors) lists every code with its cause and its fix.

<!-- snippet
import { Client, HttpProtocol, Server, TestScenario, testCase } from 'testurio';

const server = new Server('backend', {
  protocol: new HttpProtocol(),
  listenAddress: { host: 'localhost', port: 3000 },
});
const client = new Client('api', {
  protocol: new HttpProtocol(),
  targetAddress: { host: 'localhost', port: 3000 },
});
const tc = testCase('health', (test) => {
  test.use(client).request('health', { method: 'GET', path: '/health' });
});
-->

## Failed or Broken

| Status | Meaning |
|---|---|
| `failed` | A check of the test did not pass: `assert()`, `expect()` or a schema |
| `broken` | Everything else: a timeout, a refused connection, an error in a handler, a wrong option |

```typescript
const scenario = new TestScenario({ name: 'API', components: [server, client] });
const result = await scenario.run(tc);

for (const { name, status, failure } of result.testCases) {
  if (failure) console.log(name, status, failure.code, failure.step, failure.component);
}
if (!result.passed) process.exitCode = 1;
```

`failure.error` is the original error object, `failure.expected` and `failure.actual` are the values of a check.

## Warnings

A warning tells that a test probably does not test what it seems to. It does not change the result.

| Code | Example |
|---|---|
| `WARN_UNUSED_HOOK` | A mock was never asked |
| `WARN_UNEXPECTED_MESSAGE` | A request arrived that no hook wanted, or a queue message that came [twice](/examples/message-queues#exactly-one-message) |
| `WARN_UNREACHABLE_MOCK` | A mock before it answers every call |
| `WARN_OPEN_STREAM` | The stream that a mock returned as `body` never ended |
| `WARN_NO_STEPS` | A test case or a run is empty |
| `WARN_DUPLICATE_TEST_NAME` | Two test cases of a run have one name |
| `WARN_NO_RECEIVER` | A published message or a broadcast reached nobody |
| `WARN_UNKNOWN_FIELD` | A gRPC message has a field that its `.proto` file does not know |
| `WARN_PAGE_ERROR` | The page of a [`Browser`](/guide/browser) threw an error |
| `WARN_UNEXPECTED_DIALOG` | The page opened a dialog that no hook wanted |
| `WARN_PAGE_CONNECTION` | A WebSocket or an event stream of the page does not work |
| `WARN_PAGE_LEFT` | The page has left the proxy |
| `WARN_REPORTER_FAILED` | A reporter threw an error or took more than 10 s |

They are in `warnings` of the test case and of the run:

```typescript
for (const { code, message } of result.warnings) console.warn(code, message);
```

With [`@testurio/vitest`](/guide/test-runner) you see them in the output, also those of a passed test. [`TesturioReporter`](/guide/test-runner#reports) shows them below their tests.

### Fail on Warnings

With `failOnWarnings` a test case with a warning fails. Use it for example in CI:

```typescript
const strict = new TestScenario({
  name: 'API',
  components: [server, client],
  failOnWarnings: true,
});
```

## Secrets Are Hidden

Error messages, their details, warnings and the payloads of results show `***` instead of

- fields and headers named `password`, `passphrase`, `secret`, `token`, `apiKey`, `authorization`, `cookie`, `set-cookie` or `privateKey`, also as the end of a longer name such as `accessToken`,
- private keys in PEM form,
- passwords in URLs.

The same goes for bytes, whose first 100 are printed as hex. Secrets in compressed or encrypted bytes and in binary formats, such as Protobuf or MessagePack, are not recognized.

Your handlers and the other side always get the real values. A secret under another name, for example in a field `pin`, is not recognized.

## Errors in Your Own Code

- An error that a handler, a factory or `exec()` throws, or a promise that it rejects, fails the step with `ERR_HANDLER_THREW`. The original error is in `cause`. Errors of assertion libraries stay as they are.
- Testurio installs no handlers for uncaught errors of the process. An error in a timer or in a promise that nobody awaits reaches your test runner as it does without Testurio. Return or await every promise in a handler.
- Variables outside of a test case keep their values from one test case to the next, and parallel test cases share them. Set them in `before()`, or keep state in the mock of one test case.
