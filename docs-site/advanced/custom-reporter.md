# Custom Reporter

A reporter is an object with a name and the events it needs:

```typescript
import { writeFileSync } from 'node:fs';
import { TestScenario, type TestReporter } from 'testurio';

const failures: string[] = [];

const failureReporter: TestReporter = {
  name: 'failures',

  onTestCaseComplete(result) {
    if (!result.passed) failures.push(`${result.scenario.name} > ${result.name}: ${result.error}`);
  },

  onError(error, { scenario }) {
    failures.push(`${scenario.name}: ${error.message}`);
  },

  onComplete() {
    writeFileSync('failures.txt', failures.join('\n'));
  },
};

const scenario = new TestScenario({ name: 'User API' });
scenario.addReporter(failureReporter);
```

It can also be a class: `class MyReporter implements TestReporter`.

## Events

| Event | When | Argument |
|---|---|---|
| `onStart` | The run begins | `{ name, startTime }` |
| `onTestCaseStart` | A test case begins | `{ name }` |
| `onStepStart` | A step begins | `{ stepNumber, type, description, componentName, messageType, startTime }` |
| `onStepComplete` | A step has ended. Not for skipped steps | The [result of the step](#results-of-steps) |
| `onTestCaseComplete` | A test case has ended | Its [result](/api/core#testcaseresult) |
| `onComplete` | The run has ended | The [result of the run](/api/core#testresult) |
| `onError` | An error outside of the test cases: start and stop of components, `init()`, `stop()` | The error, and the `scenario` as the second argument |

All events are optional. Each argument also has

- `scenario: { id, name }`. The id stays the same in all runs of a scenario.
- `testCase: { id, name }` for the events of test cases and steps. Test cases may run at the same time, so use this id to tell their steps apart. Every run of a test case has a new id.

An event may return a promise. The next event comes when it has settled, and `run()` ends after the last one. An error, or an event that takes longer than 10 s, gives a `WARN_REPORTER_FAILED` warning and does not change the result.

## Results of Steps

| Field | Description |
|---|---|
| `stepNumber`, `type`, `description` | For example `3`, `"onResponse"`, and a text. `type` is a `StepType` |
| `componentName`, `messageType` | The component, and the operation, message or topic |
| `status` | `"passed"`, `"failed"`, `"broken"` or `"skipped"` |
| `passed` | `true` for `"passed"` |
| `duration`, `startTime`, `endTime` | Times in ms |
| `error`, `stackTrace` | Texts of the error |
| `assertions` | `{ passed, description, expected, actual, error, sourceLocation }` of each check |
| `metadata` | Payloads of the step: `request`, `response`, `message` or `payload`. Their values are `unknown` |

Passwords, tokens and other secrets in `metadata` and in error texts are already replaced by `***`.

```typescript
const payloadReporter: TestReporter = {
  name: 'payloads',
  onStepComplete({ testCase, stepNumber, metadata }) {
    if (metadata?.response !== undefined) console.log(testCase.name, stepNumber, metadata.response);
  },
};
```

A reporter that reads payloads sets `needsPayloads: true`. With `scenario.run()` the payloads are always there, also without it. It is meant for test runners that report from another process and may leave them out.

```typescript
const responseReporter: TestReporter = {
  name: 'responses',
  needsPayloads: true,
  onStepComplete({ metadata }) {
    if (metadata?.response !== undefined) console.log(metadata.response);
  },
};
```

A component of your own can have its own step types and fields of `metadata`. Declare them once, then every reporter knows them:

```typescript
declare module 'testurio' {
  interface StepMetadata {
    query?: string;
  }
  interface CustomStepTypes {
    runQuery: true;
  }
}

const queryReporter: TestReporter = {
  name: 'queries',
  onStepComplete({ type, metadata }) {
    if (type === 'runQuery') console.log(metadata?.query);
  },
};
```

Without the declaration the component works as well, but a comparison with an unknown name does not compile. Keep a `default` in a `switch` over `type`: a reporter also gets steps that nobody has declared.

## Publishing

Name a package `testurio-reporter-*` and make `testurio` a peer dependency:

```json
{
  "peerDependencies": {
    "testurio": "^0.9.0"
  }
}
```
