# Test Runner

With `@testurio/vitest` each test case is a test of [Vitest](https://vitest.dev) 5: with its own line in the output, a filter, a retry, and a run button in the editor.

```bash
npm install testurio @testurio/vitest vitest --save-dev
```

## First Test

Call `scenarioTest()` in the `describe()` that the scenario belongs to. It returns the function that declares its test cases:

```typescript
import { scenarioTest } from '@testurio/vitest';
import { Client, HttpProtocol, Server } from 'testurio';
import { describe } from 'vitest';

interface UserApi {
  getUser: {
    request: { method: 'GET'; path: '/users/{id}' };
    response: { code: 200; body: { id: number; name: string } };
  };
}

const backend = new Server('backend', {
  protocol: new HttpProtocol<UserApi>(),
  listenAddress: { host: 'localhost', port: 3000 },
});
const api = new Client('api', {
  protocol: new HttpProtocol<UserApi>(),
  targetAddress: { host: 'localhost', port: 3000 },
});

describe('Users', () => {
  const test = scenarioTest({ components: [backend, api] });

  test('Get user', (t) => {
    t.use(api).request('getUser', { method: 'GET', path: '/users/1' });
    t.use(backend)
      .onRequest('getUser', { method: 'GET', path: '/users/{id}' })
      .mockResponse(() => ({ code: 200, body: { id: 1, name: 'Alice' } }));
    t.use(api).onResponse('getUser').assert('is Alice', (res) => res.body.name === 'Alice');
  });
});
```

```bash
npx vitest run
npx vitest run -t "Users > Get user"
```

The components start before the first test of the scenario and stop after the last one. When no test of a scenario is selected, nothing starts.

The function given to `test()` declares steps and is not `async`. `test()` returns the test case, so `.before()`, `.after()`, `.tags()` and the others work as with `testCase()`. All options are in the [reference](/api/vitest).

## Order

| Wish | Code |
|---|---|
| One after another (default) | `scenarioTest({ components })` |
| All at the same time | `scenarioTest({ components, concurrent: true })` |
| A part at the same time | `test.describe('Batch', { concurrent: true }, () => { ... })` |
| Stop at the first failure | `test.describe('Checkout', { stopOnFailure: true }, () => { ... })` |
| Two scenarios at the same time | `describe.concurrent('Users', ...)` and `describe.concurrent('Orders', ...)` |

Vitest runs at most `maxConcurrency` tests of a file at the same time, 5 by default. Test files run in parallel, so each file needs its own ports or `port: 0`. `fileParallelism: false` in `vitest.config.ts` runs them one after another.

## Flows

In a `test.describe()` with `stopOnFailure` the test cases build on each other:

```typescript
import { scenarioTest } from '@testurio/vitest';
import { describe } from 'vitest';

describe('Shop', () => {
  const test = scenarioTest({ components: [] });

  test.describe('Checkout', { stopOnFailure: true }, () => {
    test('Log in', (t) => { /* steps */ });
    test('Order', (t) => { /* steps */ });
    test('Pay', (t) => { /* steps */ });
  });
});
```

- After a failure, also one of `beforeEach()` or `afterEach()`, the later ones are skipped, with the note `"Log in" failed`.
- With `--retry` the failed one runs again, and when it passes, the later ones run too.
- When only `Pay` is selected, by `-t` or in the editor, `Log in` and `Order` run first inside of its test.

A plain `describe()` may stand in a scenario too. It only groups names.

## Existing Test Cases

`scenarioTests()` runs test cases that you have made with `testCase()`:

```typescript
import { scenarioTests } from '@testurio/vitest';
import { scenario, testCase } from 'testurio';
import { describe } from 'vitest';

describe('Existing shop', () => {
  const shop = scenario({ name: 'Shop' });
  const logIn = testCase('Log in', () => { /* steps */ });
  const pay = testCase('Pay', () => { /* steps */ });
  const search = testCase('Search', () => { /* steps */ });

  // The inner list is one flow: a describe() with the name "Log in -> Pay"
  scenarioTests(shop, [[logIn, pay], search], { stopOnFailure: true });
});
```

## Time Limits and Retries

The limits of testurio count, and their errors tell what a test waited for: `timeout` and `stopTimeout` in `scenarioTest()`. `testTimeout` and `hookTimeout` of Vitest do not apply to these tests.

Set `timeout`: without it a test case as a whole has no limit, and neither have `exec()` and unary gRPC calls. A query that hangs would never end.

A retry of Vitest runs only the test case again. The components, `init` and `stop` run once.

## Reports

`TesturioReporter` prints the lines of Vitest with the steps of failed tests and all [warnings](/guide/errors-and-warnings#warnings), and gives [reporters](/guide/reporting) such as Allure the results of all files:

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

```text
 ✓ users.test.ts > Users > Get user 21ms
 × users.test.ts > Users > Log in 12ms
   → Assertion "is ok" failed: expected 200, received 401
     ✓ 1 Request login
     ✓ 2 Handle request login
     ✗ 3 Handle response for login
```

Below a failed test stands its error in one line; "Failed Tests" at the end has the whole text. With `verbose: true` it prints the steps of all tests and what they have sent and received. Without this reporter the warnings are texts on stderr.

### Live View

In a terminal the reporter shows the test cases that run now, with their steps and what each one waits for:

![Two finished test cases above two that run, each with its steps and times](/live-view.png)

- The one that has run longest is at the top. What does not fit into the window is counted, for example `+3 more`.
- The last line tells how many tests are done: `12 of 40 done, 1 failed`. The total grows while files load. Tests that a filter or `skip` leaves out do not count.
- Test cases with equal names have their file before them while they run at the same time. With several projects of Vitest each line starts with its project: `|api| Users > Get user`.
- Components that start or stop have a line too: `Users  starting components  2.3s`.
- Tests without `scenarioTest()` have their name and time, but no steps.

In CI, in a pipe, with `TERM=dumb` and in a window with fewer than 5 rows or 30 columns there are only the lines of finished tests. The option `view` decides it yourself:

```typescript
// vitest.config.ts
import TesturioReporter from '@testurio/vitest/reporter';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    reporters: [new TesturioReporter({ view: 'plain' })],
  },
});
```

| `view` | Running test cases are shown |
|---|---|
| `'auto'` (default) | in a terminal, not in CI |
| `'live'` | in a terminal, also in CI |
| `'plain'` | never |

- `default`, `verbose` and other reporters of Vitest that write to the terminal do not belong beside `TesturioReporter`: with one of them, or an object of your own class that extends one, it uses the plain view and tells which one to remove. A reporter that is given by its path is not noticed.
- Colours follow `NO_COLOR` and `FORCE_COLOR`.
- What tests, `globalSetup` and plugins print stays above the live view, up to 0.1 seconds later.
- A window that becomes lower than the live view can keep an old copy of it above.

The live view can erase lines in two cases:

- **A child process writes to the terminal itself**, for example a server that `globalSetup` starts with `stdio: 'inherit'`. Send its output through `process.stdout`: `child.stdout.pipe(process.stdout)`.
- **The window gets narrower in a terminal that does not wrap its lines again**, for example the old console of Windows.

With `view: 'plain'` no line is ever erased.

## CI

Add the reporters of Vitest that your CI reads:

```typescript
// vitest.config.ts
import TesturioReporter from '@testurio/vitest/reporter';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    reporters: [new TesturioReporter(), 'github-actions', 'junit'],
    outputFile: { junit: 'junit.xml' },
  },
});
```

- **GitHub Actions:** errors and warnings are shown at their lines in the pull request. Vitest adds `github-actions` by itself only when `reporters` is not set.
- **JUnit:** a warning is a property of its test.
- A failed `stop` fails the run: exit code 1 and an entry in JUnit. The `json` reporter of Vitest has only `success: false` for it.

## Editors

- **VS Code** with the Vitest extension: each `test()`, `test.describe()` and `describe()` has a button to run or debug it.
- **WebStorm, IntelliJ IDEA:** expected to work, not tested. Vitest 5 needs version 2026.2.4 or later. Name the function `test`, because other names get no button. If `test.describe()` has none, use a plain `describe()` for the group.

Time limits are off while a debugger is attached. What has no button is listed in [Limits](/guide/limits#vitest).

## Ctrl+C

| Command | What is cleaned up |
|---|---|
| `vitest run`, then Ctrl+C | Processes and ports. `after()`, `stop` and the end of kept components do not run, so test data stay behind |
| `vitest` (watch mode), then Ctrl+C | Everything |
| A failure, a time limit or `--bail` | Everything |

If old data can break the next run, remove them in `init`.

## Several Files

Components that all files use, such as a proxy between two real systems, can keep running from the first to the last file: see [Keep Components Running](/guide/kept-components#several-test-files).
