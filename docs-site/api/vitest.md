# @testurio/vitest

Test cases as tests of [Vitest](https://vitest.dev) 5.1.1 or later. The guide is [Test Runner](/guide/test-runner).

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
| `name` | `string` | Name of the `describe()` or file | For reports and errors |
| `concurrent` | `boolean` | `false` | Test cases and groups run at the same time |
| `init` | `(t) => void` | - | Steps before all test cases, like `scenario.init()` |
| `stop` | `(t) => void` | - | Steps after all test cases, like `scenario.stop()` |
| `timeout`, `stopTimeout`, `failOnWarnings`, `description`, `metadata` | | | As in [`scenario()`](/api/core) |

When the start fails, each test of the scenario fails with its reason. When `stop` or the stop of a component fails, the `describe()` fails and its tests stay passed.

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

## Errors

All codes are in [Errors and Warnings](/api/errors#vitest).
