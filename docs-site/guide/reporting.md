# Reporting

`scenario.run()` returns the [result](/api/core#testresult). Reporters write it somewhere else as well, while the tests run or at their end.

<!-- snippet
import { Client, HttpProtocol, TestScenario, testCase } from 'testurio';

const client = new Client('api', { protocol: new HttpProtocol(), targetAddress: { host: 'localhost', port: 3000 } });
const tc = testCase('a test case', () => {});
-->

```typescript
import { JsonReporter } from 'testurio';
import { AllureReporter } from '@testurio/reporter-allure';

const scenario = new TestScenario({ name: 'User API', components: [client] });

scenario.useConsoleReporter({ verbose: true });
scenario.addReporter(new JsonReporter());
scenario.addReporter(new AllureReporter({ resultsDir: 'allure-results' }));

const result = await scenario.run(tc);
if (!result.passed) process.exitCode = 1;
```

| Reporter | Description |
|---|---|
| `ConsoleReporter({ verbose })` | Prints the test cases and the errors, with `verbose` also the steps. For scripts without a test runner: with Vitest use [`TesturioReporter`](/guide/test-runner#reports). `NO_COLOR` and `FORCE_COLOR` count. `useConsoleReporter()` adds one |
| `JsonReporter({ prettyPrint })` | Prints the result as JSON. `getOutput()` returns the text. `prettyPrint` is `true` by default |
| `SilentReporter()` | Prints nothing and keeps the results: `getResults()`, `getLastResult()` |
| `CompositeReporter([a, b])` | Passes every event to several reporters |
| `AllureReporter` | Writes files for [Allure](#allure) |

An error in a reporter does not change the result. It gives a `WARN_REPORTER_FAILED` warning.

You can also write [your own reporter](/advanced/custom-reporter).

## With Vitest

With [`@testurio/vitest`](/guide/test-runner) give the reporters to `TesturioReporter`. One object gets the results of all test files:

```typescript
// vitest.config.ts
import { AllureReporter } from '@testurio/reporter-allure';
import TesturioReporter from '@testurio/vitest/reporter';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    reporters: [new TesturioReporter({ reporters: [new AllureReporter()] })],
  },
});
```

A reporter that is added with `addReporter()` works too, but each test file has an object of its own.

`testurio run` takes them from [`run.reporters`](/api/cli#options-of-run) of `testurio.config.ts`, and from `TesturioReporter`. The same reporter in both is an error.

## Allure

```bash
npm install @testurio/reporter-allure --save-dev
```

```typescript
scenario.addReporter(
  new AllureReporter({
    environmentInfo: { 'Node.js': process.version },
    issueUrlPattern: 'https://jira.example.com/browse/{id}',
    includePayloads: true,
  })
);
```

All options are in the [reference](/api/reporter-allure). Create the report from the files with the Allure command line:

```bash
npx allure-commandline serve allure-results
```

### Metadata

The metadata of a test case become labels and links:

```typescript
const getUser = testCase('Get a user', () => {
  // steps
})
  .id('TC-001')
  .epic('Users')
  .feature('User API')
  .story('Get a user')
  .severity('critical')
  .tags('api', 'smoke')
  .issue('BUG-123')
  .description('A user is found by id');
```

### Payloads

With `includePayloads: true` each step gets its requests, responses and messages as attachments. Passwords, tokens, cookies and keys are [replaced by `***`](/guide/errors-and-warnings#secrets-are-hidden).

### Files

Components can attach files to a test case: a [`Browser`](/guide/browser#pictures-and-traces) a picture and a trace, components made with [`testurio/extend`](/advanced/extend#files) what their authors choose, such as a log. Vitest shows them at the test, and Allure at the test case. In the [result](/api/core#testcaseresult) they are in `attachments`.

### Assertions

Each `.assert()` is a step of its own below the step it belongs to, with its description and status:

```typescript
const details = testCase('Check the users', (test) => {
  test
    .use(client)
    .request('getUsers', { method: 'GET', path: '/users' })
    .onResponse()
    .assert('code is 200', (res) => res.code === 200)
    .assert('has users', (res) => Array.isArray(res.body));
});
```
