# @testurio/vitest

Test cases as tests of [Vitest](https://vitest.dev) 5.1.2 or later. The guide is [Test Runner](/guide/test-runner).

```bash
npm install testurio @testurio/vitest vitest --save-dev
```

## scenarioTest(config)

Makes a scenario in the current `describe()` or file, and returns its `test` function. A `describe()` or file has one scenario.

```typescript
import { scenarioTest } from '@testurio/vitest';
import { Client, HttpProtocol } from 'testurio';
import { describe } from 'vitest';

const api = new Client('api', {
  protocol: new HttpProtocol(),
  targetAddress: { host: 'localhost', port: 3000 },
});

describe('Users', () => {
  const test = scenarioTest({
    components: [api],
    init: (t) => { /* steps before all test cases */ },
    stop: (t) => { /* steps after all test cases */ },
  });

  test('Get user', (t) => { /* steps */ }).tags('smoke');
  test.skip('Not ready', (t) => { /* steps */ });
});
```

| Option | Type | Default | Description |
|---|---|---|---|
| `components` | `Component[]` | `[]` | Started before the first test, stopped after the last |
| `name` | `string` | Names of the `describe()` calls around it, `v1 > Users`, or of the file | For reports and errors |
| `concurrent` | `boolean` | `false` | Test cases and groups run at the same time |
| `init` | `(t) => void` | - | Steps before all test cases, like `scenario.init()` |
| `stop` | `(t) => void` | - | Steps after all test cases, like `scenario.stop()` |
| `timeout`, `stopTimeout`, `failOnWarnings`, `description`, `metadata` | | | As in [`scenario()`](/api/core) |

When the start fails, each test of the scenario fails with its reason. When `stop` or the stop of a component fails, the `describe()` fails and its tests stay passed. The components stop also when one of your hooks fails; its error is shown first.

### test(name, declare, metadata?)

Declares a test case and returns it as a [`TestCase`](/api/core). `test.only()` and `test.skip()` take the same arguments.

### test.describe(name, options?, declare)

A group of test cases. `test.describe.only()` and `test.describe.skip()` take the same arguments.

| Option | Type | Default | Description |
|---|---|---|---|
| `concurrent` | `boolean` | `false` | Its test cases run at the same time |
| `stopOnFailure` | `boolean` | `false` | A failed test case skips the later ones. Not together with `concurrent` |

No other `describe()` may stand inside of it.

## scenarioTests(scenario, testCases, options?)

Runs existing test cases, with the `init()`, `stop()` and reporters of the scenario. An inner list becomes a `describe()`, whose test cases run one after another.

```typescript
import { scenarioTests } from '@testurio/vitest';
import { scenario, testCase } from 'testurio';
import { describe } from 'vitest';

describe('Shop', () => {
  const logIn = testCase('Log in', () => { /* steps */ });
  const pay = testCase('Pay', () => { /* steps */ });
  const search = testCase('Search', () => { /* steps */ });

  scenarioTests(scenario({ name: 'Shop' }), [[logIn, pay], [search]], {
    concurrent: true,
    stopOnFailure: true,
  });
});
```

| Option | Type | Default | Description |
|---|---|---|---|
| `concurrent` | `boolean` | `false` | Test cases and lists run at the same time |
| `stopOnFailure` | `boolean` | `false` | A failed test case skips the later ones of its list. Needs inner lists |

## TesturioReporter

A reporter for `vitest.config.ts`. It extends the `verbose` reporter of Vitest:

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

| Option | Type | Default | Description |
|---|---|---|---|
| `verbose` | `boolean` | `false` | Print the steps of all tests, and one line for each payload |
| `reporters` | `TestReporter[]` | `[]` | [Reporters of testurio](/guide/reporting). Each is one object for all test files |
| `view` | `'auto' \| 'live' \| 'plain'` | `'auto'` | Whether the terminal shows the [running test cases](/guide/test-runner#live-view). `'auto'`: in a terminal, but not in CI. `--view` and `run.view` of `testurio run` win |

- `new TesturioReporter()` checks its options when it compiles. With the name in a list, `["@testurio/vitest/reporter", { verbose: true }]`, a wrong option is found only at the start: Vitest accepts any object there.
- The reporters get a test case when Vitest has its final result: after its retries, and with errors of `afterEach()`. Skipped tests are not reported.
- Reporters that are added to a scenario with `addReporter()` still run in the process of the test file.
- The reporter also checks that a component with `lifetime: 'run'` has [one process](/guide/kept-components#several-test-files).

On the command line: `vitest run --reporter=@testurio/vitest/reporter`. [`testurio run`](/guide/test-runner#the-command) has the reporter already. If it is in the config, its options count too, and a class that extends it is used itself.

## Errors

All codes are in [Errors and Warnings](/api/errors#vitest).
