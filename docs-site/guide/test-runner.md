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

## The Command

`testurio run` is Vitest with the settings that end-to-end tests need:

```bash
npm install @testurio/cli --save-dev

npx testurio run
npx testurio run users -t "Users > Get user"
npx testurio run -- --pool threads      # other options of Vitest
```

- Ctrl+C ends the running step, then `after()`, `stop` and the stop of all components still run.
- Test files run one after another, so all of them can use the same ports. `--parallel` runs them at the same time.
- Components with `lifetime: 'run'` need [no settings](/guide/kept-components#testurio-run).
- Steps of failed tests and warnings are printed without a reporter in `vitest.config.ts`.
- In a terminal the running test cases are shown with their steps: the [live view](#live-view).
- `-t` that matches no test is an error, for example because of a typo.

There are two config files. `testurio.config.ts` is for this command only, `vitest.config.ts` also for editors and `vitest`:

```typescript
// testurio.config.ts
import { defineConfig } from '@testurio/cli';
import { AllureReporter } from '@testurio/reporter-allure';

export default defineConfig({
  run: {
    include: ['tests/e2e/**/*.test.ts'],
    timeout: 30_000,
    reporters: [new AllureReporter()],
  },
});
```

```typescript
// vitest.config.ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    fileParallelism: false,
    retry: 1,
  },
});
```

Both files are optional. All options are in the [reference](/api/cli#testurio-run-files).

## Order

| Wish | Code |
|---|---|
| One after another (default) | `scenarioTest({ components })` |
| All at the same time | `scenarioTest({ components, concurrent: true })` |
| A part at the same time | `test.describe('Batch', { concurrent: true }, () => { ... })` |
| Stop at the first failure | `test.describe('Checkout', { stopOnFailure: true }, () => { ... })` |
| Two scenarios at the same time | `describe.concurrent('Users', ...)` and `describe.concurrent('Orders', ...)` |

Vitest runs at most `maxConcurrency` tests of a file at the same time, 5 by default. `vitest` runs test files in parallel, so each file needs its own ports or `port: 0`. `fileParallelism: false` in `vitest.config.ts`, or `testurio run`, runs them one after another.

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

Set `timeout`: without it a test case as a whole has no limit, and neither have `exec()` and unary gRPC calls. A query that hangs would never end. `testurio run` has a limit for all of them: `--timeout`, or `timeout` in its config.

A retry of Vitest runs only the test case again. The components, `init` and `stop` run once.

## Reports

`testurio run` has this reporter already, and its `reporters` are in `testurio.config.ts`. For `vitest` add it yourself. `testurio run` then uses it too, with its options, also when it is a class of your own that extends `TesturioReporter`. So name each reporter, such as Allure, in one of the two files: the same one in both is an error.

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

In a terminal `testurio run`, and `vitest` with `TesturioReporter`, show the test cases that run now, with their steps and what each one waits for:

![Two finished test cases above two that run, each with its steps and times](/live-view.png)

- The one that has run longest is at the top. What does not fit into the window is counted, for example `+3 more`.
- The last line tells how many tests are done: `12 of 40 done, 1 failed`. The total grows while files load. Tests that a filter or `skip` leaves out do not count.
- Test cases with equal names have their file before them while they run at the same time. With several projects of Vitest each line starts with its project: `|api| Users > Get user`.
- Components that start or stop have a line too: `Users  starting components  2.3s`. Those with `lifetime: 'run'` stop after the live view has ended.
- Tests without `scenarioTest()` have their name and time, but no steps.

In CI (`CI` is set, but not to `false` or `0`), in a pipe, with `TERM=dumb` and in a window with fewer than 5 rows or 30 columns there are only the lines of finished tests. Decide it yourself with a flag, in `testurio.config.ts` or in `vitest.config.ts`. The first one that is set counts:

```bash
npx testurio run --view plain
```

```typescript
// testurio.config.ts
import { defineConfig } from '@testurio/cli';

export default defineConfig({
  run: { view: 'plain' },
});
```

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

- `default`, `verbose` and other reporters of Vitest that write to the terminal do not belong beside `TesturioReporter`. `testurio run` leaves them out, and `--reporter dot` prints instead of the live view. With `vitest` and one of them there is the plain view, and a line that tells which one to remove. With an object of your own class that extends one, this is so for `testurio run` too. A reporter that is given by its path is not noticed.
- Colours follow `NO_COLOR` and `FORCE_COLOR`.
- What tests, `globalSetup` and plugins print stays above the live view, up to 0.1 seconds later.
- A window that becomes lower than the live view can keep an old copy of it above.

The live view can erase lines in two cases:

- **A child process writes to the terminal itself**, for example a server that `globalSetup` starts with `stdio: 'inherit'`. Send its output through `process.stdout`: `child.stdout.pipe(process.stdout)`.
- **The window gets narrower in a terminal that does not wrap its lines again**, for example the old console of Windows.

With `view: 'plain'` no line is ever erased.

## CI

With the command, name the reporters of Vitest that your CI reads. In GitHub Actions errors and warnings are shown at their lines without a flag:

```bash
npx testurio run --reporter junit --output-file junit.xml
```

Several machines can share the test files. The last command joins their results:

```bash
npx testurio run --shard 1/2 --reporter blob --output-file blobs/1.json
npx testurio run --shard 2/2 --reporter blob --output-file blobs/2.json
npx testurio run -- --merge-reports=blobs
```

Reporters of testurio, such as Allure, get all results in the last run too.

With `vitest` the reporters are in its config:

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

- **GitHub Actions:** Vitest adds `github-actions` by itself only when `reporters` is not set.
- **JUnit:** a warning is a property of its test.
- A failed `stop` fails the run: exit code 1 and an entry in JUnit. The `json` reporter of Vitest has only `success: false` for it.

## Editors

- **VS Code** with the Vitest extension: each `test()`, `test.describe()` and `describe()` has a button to run or debug it.
- **WebStorm, IntelliJ IDEA:** expected to work, not tested. Vitest 5 needs version 2026.2.4 or later. Name the function `test`, because other names get no button. If `test.describe()` has none, use a plain `describe()` for the group.

The Stop button of VS Code ends the process after about 1 s; `"vitest.forceCancelTimeout": 10000` in the settings of VS Code gives the cleanup more time.

Time limits are off while a debugger is attached. What has no button is listed in [Limits](/guide/limits#vitest).

## Ctrl+C

| Command | What is cleaned up |
|---|---|
| `testurio run`, then Ctrl+C or SIGTERM | Everything. The live view shows the scenarios whose components stop. The command ends when the cleanup is done or its limits are over |
| `testurio run`, then Ctrl+C twice | As `vitest run` |
| `testurio run`, then its terminal is closed (SIGHUP), or the reader of its output ends (EPIPE), for example `testurio run \| head` | As `vitest run` |
| `vitest run`, then Ctrl+C | Processes and ports, but a [browser can stay](/guide/limits#browser). `after()`, `stop` and the end of kept components do not run, so test data stay behind |
| `vitest` (watch mode), then Ctrl+C | Everything |
| A failure, a time limit or `--bail` | Everything |

The running step ends at once. Each other part has at most `stopTimeout` from then on, 5 s by default, or `timeout` if it is shorter: a start with its `init`, `after()`, `stop` and the stop of a component. Only `stopTimeout: 0` without `timeout`, or code that blocks its process, can take longer: press Ctrl+C again.

Ordinary tests of Vitest end without their `afterAll()`, and so do test files that call `scenario.run()` themselves.

If old data can break the next run, remove them in `init`.

On Windows only a key in a console is a signal. A process that is ended from outside cleans up nothing.

## Several Files

Components that all files use, such as a proxy between two real systems, can keep running from the first to the last file: see [Keep Components Running](/guide/kept-components#several-test-files).

Containers for all files start in `globalSetup` of Vitest. With `testurio run` they end [after the kept components](/guide/kept-components#servers-of-globalsetup). `inject()` gives their addresses to the tests:

```typescript
// global-setup.ts
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  interface ProvidedContext {
    databaseUrl: string;
  }
}

export default async function setup(project: TestProject) {
  const container = await new PostgreSqlContainer('postgres:18').start();
  project.provide('databaseUrl', container.getConnectionUri());
  return () => container.stop();
}
```

`globalSetup: './global-setup.ts'` in `vitest.config.ts` runs it, also for `testurio run`. A test file reads the address with `inject('databaseUrl')`.
