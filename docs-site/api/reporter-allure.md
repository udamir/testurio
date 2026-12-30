# @testurio/reporter-allure

Writes the results as files for [Allure](https://allurereport.org).

```bash
npm install @testurio/reporter-allure --save-dev
```

## AllureReporter

```typescript
import { TestScenario } from 'testurio';
import { AllureReporter } from '@testurio/reporter-allure';

const scenario = new TestScenario({ name: 'User API' });

scenario.addReporter(
  new AllureReporter({
    resultsDir: 'allure-results',
    environmentInfo: { 'Node.js': process.version },
    labels: [{ name: 'owner', value: 'team-api' }],
    tmsUrlPattern: 'https://testrail.example.com/index.php?/cases/view/{id}',
    issueUrlPattern: 'https://jira.example.com/browse/{id}',
    includePayloads: true,
  })
);
```

| Option | Type | Default | Description |
|---|---|---|---|
| `resultsDir` | `string` | `"allure-results"` | Folder for the files |
| `environmentInfo` | `Record<string, string>` | — | Shown on the overview of the report |
| `labels` | `Label[]` | — | Labels for all test cases |
| `tmsUrlPattern` | `string` | — | Link for `.id()`, with `{id}` |
| `issueUrlPattern` | `string` | — | Link for `.issue()`, with `{id}` |
| `defaultEpic` | `string` | — | Epic of test cases without `.epic()` |
| `defaultFeature` | `string` | — | Feature of test cases without `.feature()` |
| `includePayloads` | `boolean \| "attachments" \| "both"` | `false` | Attach the payloads of the steps. The two texts mean the same as `true` |

A wrong or unknown option throws `ERR_INVALID_OPTION`.

With [`@testurio/vitest`](/guide/test-runner#reports) give it to `TesturioReporter` in `vitest.config.ts`.

## Ordinary Tests of Vitest

`AllureReporter` writes the test cases of testurio. For ordinary tests there is [`allure-vitest`](https://allurereport.org/docs/vitest/). It writes every test of its run, so in one run with both the test cases of testurio would be there twice, also when the tests are in separate projects. Use two runs with one folder:

```bash
vitest run --config vitest.scenarios.config.ts   # TesturioReporter with AllureReporter
vitest run --config vitest.unit.config.ts        # allure-vitest
npx allure-commandline serve allure-results
```

## Payloads

Every payload is a file of its own: a text as text, bytes as they are, everything else as JSON. Passwords, tokens, cookies and keys are replaced by `***`, also in `environmentInfo`. In bytes there can be a `*` for each byte of the secret.

| Component | Payloads |
|---|---|
| `Client` | `request` of `request()`, `response` of `onResponse()` and `waitResponse()` |
| `Server` | `request` and `response` of its hooks |
| `AsyncClient` | `message` of `sendMessage()`, `onEvent()`, `waitEvent()`; `payload` of `connect()` with parameters |
| `AsyncServer` | `message` of `onMessage()`, `waitMessage()`, `sendEvent()`, `broadcast()` |
| `Publisher`, `Subscriber` | `message` of their steps |
| `DataSource` | `request` (the description) and `response` (what the callback has returned) of `exec()` |

## Statuses

| Status | Meaning |
|---|---|
| `passed` | No error. Warnings are in the description of the test case |
| `failed` | A check did not pass: `assert()`, `expect()` or a schema |
| `broken` | Any other error, for example a timeout or a refused connection |
| `skipped` | A step that did not run because of an earlier error |

What fails outside of the test cases is one `broken` result with the name of the scenario: `stop()`, the stop of a component, or a warning of the scenario with `failOnWarnings`. A failed start or `init()` is in the result of each test case instead. With `TesturioReporter` a test file that does not load and an unhandled rejection are also a `broken` result, with the name of the file.

## History

Allure finds the earlier results of a test case by the names of its scenario and of the test case. Test cases with the same name in one scenario are told apart by their order.

With `TesturioReporter` of [`@testurio/vitest`](/api/vitest#testurioreporter) the test file counts too, and the scenario has the names of all `describe()` calls around it: `v1 > Users`. So tests with equal names in two files, projects or `describe()` calls stay apart. Scenarios that still have equal names in one file get a number in their order: `tests/users.test.ts#2: Users`. A test in a group has the name of the group before its own: `Admin > Get user`. The history of a test starts again when

- it moves from `scenario.run()` to `@testurio/vitest`,
- its file or its project is renamed, or the file is moved,
- one of the `describe()` or `test.describe()` calls around it is renamed.

## Create the Report

```bash
npx allure-commandline serve allure-results
```

## Files

| File | Content |
|---|---|
| `{uuid}-result.json` | A test case, or what failed outside of them |
| `{uuid}-container.json` | The test cases of a scenario |
| `{uuid}-attachment.{ext}` | A payload, or a file of a component such as the picture of a [`Browser`](/guide/browser#pictures-and-traces) |
| `environment.properties` | `environmentInfo` |

If a file cannot be written, the result of the run has a `WARN_REPORTER_FAILED` warning.
