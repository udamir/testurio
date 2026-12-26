# @testurio/vitest

Runs the test cases of [Testurio](https://github.com/udamir/testurio) as tests of [Vitest](https://vitest.dev) 5: with a filter, retries, flows and run buttons in VS Code.

## Installation

```bash
npm install testurio @testurio/vitest vitest --save-dev
# or
pnpm add -D testurio @testurio/vitest vitest
```

## Usage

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
  // Starts the components before the first test and stops them after the last one
  const test = scenarioTest({ components: [backend, api] });

  test('Get user', (t) => {
    t.use(api).request('getUser', { method: 'GET', path: '/users/1' });
    t.use(backend)
      .onRequest('getUser', { method: 'GET', path: '/users/{id}' })
      .mockResponse(() => ({ code: 200, body: { id: 1, name: 'Alice' } }));
    t.use(api).onResponse('getUser').assert('is Alice', (res) => res.body.name === 'Alice');
  });

  // The later test cases are skipped when an earlier one fails
  test.describe('Checkout', { stopOnFailure: true }, () => {
    test('Log in', (t) => { /* steps */ });
    test('Pay', (t) => { /* steps */ });
  });
});
```

`scenarioTests(scenario, [getUser, createUser])` runs test cases that were made with `testCase()`.

Run it with `npx vitest run`, or with `npx testurio run` of [`@testurio/cli`](https://www.npmjs.com/package/@testurio/cli), which also cleans up on Ctrl+C.

## Reporter

In a terminal it shows the running test cases with their steps:

![Running test cases with their steps](https://udamir.github.io/testurio/live-view.png)

For `vitest run`: steps of failed tests, warnings, and one Allure report for all files:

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

## Documentation

- [Test Runner](https://udamir.github.io/testurio/guide/test-runner.html)
- [Reference](https://udamir.github.io/testurio/api/vitest.html)

## License

MIT
