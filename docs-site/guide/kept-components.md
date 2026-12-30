# Keep Components Running

A component starts and stops with each scenario. With `lifetime` it keeps running, so other systems stay connected to a proxy while one scenario after another uses it.

```typescript
import { AsyncClient, Client, HttpProtocol, scenario, Server, stopKept, testCase } from 'testurio';
import { WebSocketProtocol } from '@testurio/protocol-ws';

interface UserApi {
  getUser: {
    request: { method: 'GET'; path: '/users/{id}' };
    response: { code: 200; body: { name: string } };
  };
}
interface Feed {
  clientMessages: { subscribe: { channel: string } };
  serverMessages: { subscribed: { channel: string } };
}

const proxy = new Server('proxy', {
  protocol: new HttpProtocol<UserApi>(),
  listenAddress: { host: 'localhost', port: 3000 },
  targetAddress: { host: 'localhost', port: 4000 },
  lifetime: 'run',
});

const feed = new AsyncClient('feed', {
  protocol: new WebSocketProtocol<Feed>(),
  targetAddress: { host: 'localhost', port: 5000 },
  autoConnect: true,
  lifetime: 'run',
});

// Starts with each scenario
const client = new Client('api', {
  protocol: new HttpProtocol<UserApi>(),
  targetAddress: { host: 'localhost', port: 3000 },
});

const getUser = testCase('get a user', (test) => {
  test.use(client).request('getUser', { method: 'GET', path: '/users/1' });
  test.use(client).onResponse('getUser').assert((res) => res.code === 200);
});

const subscribe = testCase('subscribe', (test) => {
  test.use(feed).sendMessage('subscribe', { channel: 'orders' });
  test.use(feed).waitEvent('subscribed');
});

try {
  const users = await scenario({ name: 'Users', components: [proxy, client] }).run(getUser);
  // The same proxy, still running
  const live = await scenario({ name: 'Feed', components: [proxy, feed] }).run(subscribe);
  if (!users.passed || !live.passed) process.exitCode = 1;
} finally {
  await stopKept();
}
```

| `lifetime` | Starts | Stops |
|---|---|---|
| `'scenario'` (default) | With each scenario | With each scenario |
| `'file'` | With the first scenario that uses it | With `stopKept('file')` or `stopKept()` |
| `'run'` | With the first scenario that uses it | With `stopKept()` |

`stopKept()` stops the clients first, then the proxies and the servers. It resolves with the errors of components that did not stop. Call it at the end, when no scenario runs: an open port keeps the Node process alive.

## Several Test Files

With [`@testurio/vitest`](/guide/test-runner) nobody has to call `stopKept()`: a `'file'` component stops after the last test of its file, a `'run'` component after the last file. Define it in a module that all files import:

```typescript
// components.ts
import { Client, HttpProtocol, Server } from 'testurio';

export const gateway = new Server('gateway', {
  protocol: new HttpProtocol(),
  listenAddress: { host: 'localhost', port: 3000 },
  targetAddress: { host: 'localhost', port: 4000 },
  lifetime: 'run',
});
export const orders = new Client('orders', {
  protocol: new HttpProtocol(),
  targetAddress: { host: 'localhost', port: 3000 },
});
```

```typescript
// orders.test.ts, and all other files in the same way
import { scenarioTest } from '@testurio/vitest';
import { describe } from 'vitest';
import { gateway, orders } from './components';

describe('Orders', () => {
  const test = scenarioTest({ components: [gateway, orders] });

  test('Create an order', (t) => { /* steps */ });
});
```

### testurio run

[`npx testurio run`](/guide/test-runner#the-command) needs no settings: it finds the files with a `'run'` component and gives them one process.

- It looks for `lifetime: 'run'` in the code of your test files and of what they import, not in `node_modules`. A value from a variable is not found: set `isolate: false` in `vitest.config.ts` then.
- All test files of the project share this process. Files of other [projects](https://vitest.dev/guide/projects) stay isolated.
- `--parallel` and a kept component exclude each other when there is more than one file.

### Vitest and Editors

`'run'` needs one process for all files, and [`TesturioReporter`](/api/vitest#testurioreporter) checks that:

```typescript
// vitest.config.ts
import TesturioReporter from '@testurio/vitest/reporter';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    fileParallelism: false,
    isolate: false,
    reporters: [new TesturioReporter()],
  },
});
```

Without the two lines above it, every scenario with the component fails with [`ERR_KEPT_PARALLEL`](/api/errors#err_kept_parallel) or [`ERR_KEPT_ISOLATED`](/api/errors#err_kept_isolated), and nothing starts. A run of a single file needs no settings.

The files that use the component have to be in one project of Vitest and have one environment. Several projects with `isolate: false`, or a file with `// @vitest-environment`, need more processes: [`ERR_KEPT_PROCESSES`](/api/errors#err_kept_processes).

### Servers of globalSetup

A `'run'` component may need a server of [`globalSetup`](https://vitest.dev/config/globalsetup) when it stops, for example a `DataSource` that removes its test data from a database.

- **`testurio run`** first stops the components, then runs the teardown of `globalSetup`. It waits at most `teardownTimeout` of Vitest, 10 s by default. Ctrl+C keeps this order, and a second Ctrl+C ends the command at once.
- **`vitest run`** does not wait: the teardown can come first, and then the data stay. After Ctrl+C the component does not stop at all.

With `vitest run`, remove the data in the teardown of `globalSetup`, or use `lifetime: 'file'`.

### Limits

Without the reporter only the first process that Vitest starts may use the component, and tests in the others fail. Then nobody checks projects and environments: the component stops and starts again without an error.

The files share module state, module mocks, globals and fake timers. Put tests that need isolation into a [project](https://vitest.dev/guide/projects) of their own.

When a `'file'` component does not stop, its file fails. When a `'run'` component does not stop, the reason is written to stderr. The exit code of `vitest` stays as it is, that of `testurio run` is `1`, also when the process ends before the component has stopped.

## What Is Kept

| Component | Kept |
|---|---|
| `Server`, `AsyncServer` | The port and all connections, also those of other systems |
| `AsyncClient` | The connection with its login and subscriptions. Needs `autoConnect` in its options, otherwise it does not compile |
| `Client` | Its pool of connections |
| `DataSource` | The connection of its adapter |
| [`Browser`](/guide/browser) | The browser. Each test case has a new page, and `init()` logs in again for each scenario |

`Publisher` and `Subscriber` do not have the option.

Hooks and mocks still belong to their scenario. Between two scenarios a proxy forwards everything unchanged, and a mock server answers as if it had no mocks.

## Rules

- Define a kept component once, in a module that all tests import. A second object with the same port cannot start.
- One scenario at a time can use it. Another one that starts meanwhile fails with `ERR_COMPONENT_IN_USE`.
- A hook matches messages, not senders. While a test case runs, its hooks also get matching messages of other systems.
- A request of another system that starts and fails while a test case runs fails this test case. One that started before the scenario does not.
- When a scenario or test case ends while a hook works on a message or request, a kept proxy sends it on. A finished `transform()` and a `drop()` still count.
- With steady traffic and a slow hook, each test case waits up to 1 s at its end for the hook.
- A kept `AsyncClient` needs a server with the same or a longer `lifetime`. Otherwise the scenario fails with [`ERR_KEPT_TARGET`](/api/errors#err_kept_target).
- Two `DataSource` components with the same adapter need the same `lifetime`.

## When a Connection Ends

A kept `AsyncClient` that lost its connection between two test cases opens a new one, and its result has the warning [`WARN_KEPT_RECONNECTED`](/api/errors#warn_kept_reconnected). The new connection has no login and no subscriptions. If the connection breaks during a test case, that test case fails.

A kept proxy survives a restart of its backend:

- **HTTP, gRPC unary:** the next request reaches the new backend. A function as `targetAddress` is called again at the start of each scenario.
- **WebSocket, TCP, gRPC streams:** the connections that went to the old backend are closed, and the clients have to connect again.
