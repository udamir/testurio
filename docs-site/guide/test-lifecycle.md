# Test Lifecycle

What happens between `scenario.run()` and its result.

<!-- snippet
import { Client, DataSource, HttpProtocol, Server, TestScenario, testCase } from 'testurio';
import type { TestCase } from 'testurio';
import { RedisAdapter } from '@testurio/adapter-redis';

const redis = new DataSource('cache', { adapter: new RedisAdapter({ host: 'localhost' }) });
const backend = new Server('backend', { protocol: new HttpProtocol(), listenAddress: { host: 'localhost', port: 3000 } });
const proxy = new Server('proxy', {
  protocol: new HttpProtocol(),
  listenAddress: { host: 'localhost', port: 3001 },
  targetAddress: { host: 'localhost', port: 3000 },
});
const client = new Client('api', { protocol: new HttpProtocol(), targetAddress: { host: 'localhost', port: 3001 } });
declare const testCase1: TestCase;
declare const testCase2: TestCase;
-->

## Overview

```
TestScenario.run(testCases)
  │
  ├── 1. Start the components
  │     ├── DataSource, Publisher, Subscriber (one by one)
  │     ├── Mock servers, then proxies
  │     └── Clients
  │
  ├── 2. Steps of init()
  │
  ├── 3. For each test case:
  │     ├── Register its hooks
  │     ├── Steps of before(), of the test case and of after()
  │     └── Remove its hooks
  │
  ├── 4. Steps of stop()
  │
  └── 5. Stop the components in reverse order
```

## Components

```typescript
const scenario = new TestScenario({
  name: 'Test',
  components: [redis, backend, proxy, client],
});
```

The order in `components` does not matter for servers and clients: mock servers start before the proxies, a proxy after the one it forwards to, and clients last. `DataSource`, `Publisher` and `Subscriber` come before all of them, one by one in the order of the list.

A component that is not in the list can be passed to `test.use()` as well. It starts for this test case and stops after it.

With the option `lifetime` a component [keeps running](/guide/kept-components) for the following scenarios.

If a component does not start, no test case runs. Each of them ends as `broken` with `ERR_COMPONENT_START`.

## Init and Stop

Steps that run once for a run:

```typescript
// After all components have started, before the first test case
scenario.init((test) => {
  test.use(redis).exec('seed database', async (client) => {
    await client.set('config', JSON.stringify({ feature: true }));
  });
});

// After the last test case, before the components stop
scenario.stop((test) => {
  test.use(redis).exec('clean up', async (client) => {
    await client.flushdb();
  });
});
```

Hooks that `init()` declares stay for all test cases. `init()` and `stop()` can be called several times, every call adds its steps. If a step of `init()` fails, the test cases do not run; the steps of `stop()` do.

## Test Cases

1. **All hooks are registered** before the first step runs, so a mock may stand after the request it answers.
2. **The steps run one after another.** An action (`request()`, `publish()`, `exec()`) ends when it is done, a wait step when its message has arrived. After a failed step the rest is skipped.
3. **Handlers that are still running** after the last step get up to 1 s to end.
4. **The hooks are removed.**

[Matching and Waiting](/guide/matching-and-waiting) describes how long each step waits.

### Before and After

```typescript
const tc = testCase('my test', (test) => {
  test.use(client).request('health', { method: 'GET', path: '/health' });
  test.use(backend).onRequest('health', { method: 'GET', path: '/health' }).mockResponse(() => ({ code: 200 }));
})
  .before((test) => {
    test.use(redis).exec('set up', (client) => client.set('user:1', 'Alice'));
  })
  .after((test) => {
    test.use(redis).exec('clean up', (client) => client.del('user:1'));
  });
```

The steps of `after()` run also when an earlier step failed, and each of them is tried. The error of the test case is always the first one.

### Metadata

Reporters show this data:

```typescript
const described = testCase('Get user', (test) => {
  test.use(client).request('getUser', { method: 'GET', path: '/users/1' });
})
  .id('TC-001')
  .epic('User Management')
  .feature('User API')
  .story('Get User')
  .severity('critical')
  .tags('api', 'smoke')
  .issue('BUG-123')
  .description('Verifies user retrieval by ID');
```

## Running Tests

```typescript
await scenario.run(testCase1); // one test case
await scenario.run(testCase1, testCase2); // at the same time
await scenario.run([testCase1, testCase2]); // one after another
```

Test cases that run at the same time share the components. See [Test Cases in Parallel](/guide/matching-and-waiting#test-cases-in-parallel).

## Results

`run()` resolves with a `TestResult`, also when a test fails:

```typescript
const result = await scenario.run(testCase1);

if (!result.passed) {
  for (const { name, status, error, steps } of result.testCases) {
    console.log(name, status, error);
    for (const step of steps) console.log(step.stepNumber, step.description, step.status, step.duration);
  }
}
```

**`TestResult`**

| Field | Description |
|---|---|
| `passed` | All test cases passed, and nothing failed while starting, stopping or in `init()` and `stop()` |
| `testCases` | A `TestCaseResult` for each test case |
| `passedTests`, `failedTests`, `totalTests` | Counts |
| `duration`, `startTime`, `endTime` | In ms |
| `error`, `stackTrace` | Text of an error outside of the test cases |
| `warnings` | [Warnings](/guide/errors-and-warnings#warnings) of the run |
| `name` | Name of the scenario |
| `summary` | Totals of the steps, the average duration and the pass rate |

**`TestCaseResult`**

| Field | Description |
|---|---|
| `name`, `testCaseId` | Name of the test case, and an id that is unique in the run |
| `status` | `passed`, `failed` (a check) or `broken` (any other error) |
| `passed` | `true` for the status `passed` |
| `error` | Text of the first error |
| `failure` | The error as an object, with `code`, `step`, `component`, `expected` and `actual` |
| `steps` | A `TestStepResult` for each step |
| `passedSteps`, `failedSteps`, `skippedSteps`, `totalSteps` | Counts |
| `duration`, `startTime`, `endTime` | In ms |
| `warnings`, `testCaseMetadata` | Warnings and metadata of the test case |

**`TestStepResult`**

| Field | Description |
|---|---|
| `stepNumber`, `type`, `description` | For example `1`, `request` and a text about it |
| `componentName`, `messageType` | Component and operation of the step |
| `status` | `passed`, `failed`, `broken` or `skipped` |
| `passed`, `duration`, `error` | `error` is a text |
| `assertions` | Every `assert()` that ran, with its description and result |
| `metadata` | The payloads of the step |

## Time Limits

| What | Default | Change it with |
|---|---|---|
| Wait step, response step | 5 s | `.timeout(ms)` of the step |
| HTTP request | 30 s | `timeout` of `HttpProtocol`, or in the data of the request |
| gRPC unary call | none | `timeout` of `GrpcUnaryProtocol`, or in the data of the request |
| Connection of WebSocket, TCP and gRPC streams | 5 s | `timeout` of the protocol |
| `exec()` of a `DataSource` | none | `.timeout(ms)` of the step |
| `retry()` | 5 s | `timeout` of `retry()` |
| `publish()`, `publishBatch()` | 10 s | cannot be changed, except for [Redis](/api/adapter-redis) |
| Whole test case, steps of `init()`, steps of `stop()` | none | `timeout` of the scenario |
| Stop of one component | 5 s | `stopTimeout` of the scenario, `0` for none |

```typescript
const limited = new TestScenario({
  name: 'Limited',
  components: [backend, proxy, client],
  timeout: 30_000,
  stopTimeout: 10_000,
});
```

A test case that reaches `timeout` ends as `broken` with `ERR_TEST_TIMEOUT`, and the text names the step that was running.

**With a debugger** (`node --inspect`, or a debug run in the editor) these limits are off, so a breakpoint does not fail the test. The limits for cleaning up stay, such as `stopTimeout`. One line on stderr says so. Limits that a database or broker driver applies by itself are not affected.

**When a test case is cancelled**, for example because its test runner was stopped, the running step ends and the rest is skipped. The steps of `after()` with their hooks and those of `stop()` still run, and the components stop. From then on each of these parts gets no more time than the shorter of `timeout` and `stopTimeout`, 5 s by default: the start of the components together with `init()`, the steps of `after()`, and the steps of `stop()`. When the components did not start in time, `stop()` does not run.
