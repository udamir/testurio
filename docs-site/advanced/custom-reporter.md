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
| `onError` | An error outside of the test cases: start and stop of components, `init()`, `stop()`. With Vitest also [errors of a test file](#with-vitest) | The error, and the `scenario` as the second argument |

All events are optional. Each argument also has

- `scenario: { id, name, file? }`. The id stays the same in all runs of a scenario. `file` is the test file, only [with Vitest](#with-vitest).
- `testCase: { id, name }` for the events of test cases and steps. Test cases may run at the same time, so use this id to tell their steps apart. Every run of a test case has a new id.

An event may return a promise. The next event comes when it has settled, and `run()` ends after the last one. An error, or an event that takes longer than 10 s, gives a `WARN_REPORTER_FAILED` warning and does not change the result. After such an event the run waits only for `onComplete`, and no longer once that has taken too long.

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

Passwords, tokens and other secrets in `metadata` and in error texts are already replaced by `***`, in bytes by a `*` for each byte. With `addReporter()`, an object of a class in a payload is the real object, with its secrets: hide them before you write it anywhere.

```typescript
const payloadReporter: TestReporter = {
  name: 'payloads',
  onStepComplete({ testCase, stepNumber, metadata }) {
    if (metadata?.response !== undefined) console.log(testCase.name, stepNumber, metadata.response);
  },
};
```

Files that [components have attached](/advanced/extend#files), for example the picture of a [`Browser`](/guide/browser#pictures-and-traces), are in `attachments` of the result of the test case, each with `name`, `contentType` and an absolute `path`. The field is missing when there are none:

```typescript
const fileReporter: TestReporter = {
  name: 'files',
  onTestCaseComplete({ name, attachments = [] }) {
    for (const file of attachments) console.log(name, file.name, file.path);
  },
};
```

Copy a file that you want to keep: its component may remove it later.

A reporter that reads payloads sets `needsPayloads: true`. With `scenario.run()` the payloads are always there, also without it. [`TesturioReporter`](#with-vitest) leaves them out when no reporter needs them.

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

## With Vitest

[`TesturioReporter`](/api/vitest#testurioreporter) calls your reporter in the main process of Vitest, once for all test files. The events and their order are the same, with these differences:

- `scenario.file` is the path of the test file from the root of its project, always with `/`: `tests/users.test.ts`. A project with a name stands before it: `api: tests/users.test.ts`. `scenario.id` is the same in every run and has a number when two scenarios of a file have the same name.
- The name of a test case has the names of its groups in the scenario before it: `Admin > Get user`.
- All events of a test case come together when it has ended, and only for its last try. With `repeats` it is the last failed one.
- An error in a hook of Vitest, such as `beforeAll()`, fails its scenario and comes as `onError`. So does a process that ends before its test file.
- Other errors that fail the run come after all scenarios, as a run without test cases that has the name of the test file: `onStart`, `onError` for each error, `onComplete`. Examples are a file that does not load, an error in `describe()`, an unhandled rejection, and an `afterAll()` around the scenario. When Vitest does not know the file, the name is `Errors without a test file`.
- Values in `metadata` and `assertions` are copies: an object of a class is what its `toJSON()` returns, or a plain object, and a function is a text. Payloads are there only with `needsPayloads: true`.
- `failure.error` is a new `Error` with the name, the text and the stack of the original one.
- Skipped tests have no events.

## Publishing

Name a package `testurio-reporter-*` and make `testurio` a peer dependency. Name each version that you have tested: `^0.9.0` alone does not include 0.10.

```json
{
  "peerDependencies": {
    "testurio": "^0.9.0 || ^0.10.0 || ^0.11.0"
  }
}
```
