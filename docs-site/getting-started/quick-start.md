# Quick Start

This guide walks you through writing your first Testurio test — a simple HTTP API test with a mock server.

## Step 1: Install Testurio

```bash
npm install testurio @testurio/vitest vitest --save-dev
```

## Step 2: Define Your Service Types

Create a TypeScript file for your test. Start by defining the API operations you want to test:

```typescript
import { Client, HttpProtocol, Server } from 'testurio';

// Define the API operations
interface UserApi {
  getUser: {
    request: { method: 'GET'; path: '/users/{id}' };
    response: { code: 200; body: { id: number; name: string; email: string } };
  };
}
```

::: tip
You can skip type definitions and use Testurio in **loose mode** — just omit the generic parameter: `new HttpProtocol()`. Any string is then accepted as an operation ID, and bodies have the type `unknown`.
:::

## Step 3: Create Components

Define a **client** (sends requests) and a **server** (mock that handles requests):

```typescript
const server = new Server('backend', {
  protocol: new HttpProtocol<UserApi>(),
  listenAddress: { host: 'localhost', port: 3000 },
});

const client = new Client('api', {
  protocol: new HttpProtocol<UserApi>(),
  targetAddress: { host: 'localhost', port: 3000 },
});
```

## Step 4: Write a Test

`scenarioTest()` makes a scenario of the components and returns the function that declares its test cases. The order of the components does not matter: servers start before clients. Steps are written in the order messages travel through the system:

```typescript
import { scenarioTest } from '@testurio/vitest';
import { describe } from 'vitest';

describe('User API', () => {
  const test = scenarioTest({ components: [server, client] });

  test('Get user by ID', (t) => {
    const api = t.use(client);
    const backend = t.use(server);

    // 1. Client sends a GET request
    api.request('getUser', { method: 'GET', path: '/users/1' });

    // 2. Server mock handles the request and returns a response
    backend.onRequest('getUser', { method: 'GET', path: '/users/{id}' })
      .mockResponse(() => ({
        code: 200,
        body: { id: 1, name: 'Alice', email: 'alice@example.com' },
      }));

    // 3. Client asserts on the response
    api.onResponse('getUser').assert('is Alice', (res) => res.body.name === 'Alice');
  });
});
```

::: info How it works
Inside `test()`, you only declare steps — no imperative code runs. Testurio collects all steps, registers hooks first (Phase 1), then executes action steps in order (Phase 2). This ensures mock handlers are ready before any request is sent.
:::

## Step 5: Run the Test

Save the code of the steps 2 to 4 as `users.test.ts`:

```bash
npx vitest run
```

```text
 ✓ users.test.ts > User API > Get user by ID
```

Groups, parallel tests and editors are described in [Test Runner](/guide/test-runner). Without Vitest, `scenario.run()` returns the result of the test cases. It does not throw when a test fails, so the script [sets its exit code](/guide/test-lifecycle#results):

```typescript
import { TestScenario, testCase } from 'testurio';

const scenario = new TestScenario({
  name: 'User API Test',
  components: [server, client],
});

const getUserTest = testCase('Get user by ID', (test) => {
  const api = test.use(client);
  const backend = test.use(server);

  api.request('getUser', { method: 'GET', path: '/users/1' });
  backend.onRequest('getUser', { method: 'GET', path: '/users/{id}' })
    .mockResponse(() => ({
      code: 200,
      body: { id: 1, name: 'Alice', email: 'alice@example.com' },
    }));
  api.onResponse('getUser').assert((res) => res.body.name === 'Alice');
});

const result = await scenario.run(getUserTest);
if (!result.passed) process.exitCode = 1;
```

## Adding Payload Validation

Check a payload against a schema with `.validate(schema)`. It validates the whole request or response, so the schema describes the status code as well as the body. Any object with a `parse()` method works, for example a [Zod](https://zod.dev) schema:

```typescript
import { z } from 'zod';

const UserResponse = z.object({
  code: z.literal(200),
  body: z.object({
    id: z.number(),
    name: z.string(),
    email: z.email(),
  }),
});

const validateTest = testCase('Validate response payload', (test) => {
  const api = test.use(client);
  const backend = test.use(server);

  api.request('getUser', { method: 'GET', path: '/users/1' });

  backend.onRequest('getUser', { method: 'GET', path: '/users/{id}' })
    .assert('user 1 is asked for', (req) => req.params.id === '1')
    .mockResponse(() => ({
      code: 200,
      body: { id: 1, name: 'Alice', email: 'alice@example.com' },
    }));

  api.onResponse('getUser').validate(UserResponse);
});
```

See the [Schema Validation guide](/guide/schema-validation) for schema-first protocols with automatic validation.

## Proxy Mode

Instead of mocking, you can test against a real backend by adding a **proxy** between the client and server. The proxy forwards traffic while letting you inspect, transform, or selectively mock messages:

```typescript
// Real backend (or a mock acting as the backend)
const backend = new Server('backend', {
  protocol: new HttpProtocol<UserApi>(),
  listenAddress: { host: 'localhost', port: 4000 },
});

// Proxy — forwards to backend (note: both listenAddress AND targetAddress)
const proxy = new Server('proxy', {
  protocol: new HttpProtocol<UserApi>(),
  listenAddress: { host: 'localhost', port: 3000 },
  targetAddress: { host: 'localhost', port: 4000 },
});

// Client connects to the proxy
const client = new Client('api', {
  protocol: new HttpProtocol<UserApi>(),
  targetAddress: { host: 'localhost', port: 3000 },
});

const proxyScenario = new TestScenario({
  name: 'Proxy Test',
  components: [backend, proxy, client],
});

const proxyTest = testCase('Inspect traffic through proxy', (test) => {
  const api = test.use(client);
  const px = test.use(proxy);
  const be = test.use(backend);

  // Backend handles the request
  be.onRequest('getUser', { method: 'GET', path: '/users/{id}' }).mockResponse(() => ({
    code: 200,
    body: { id: 1, name: 'Alice', email: 'alice@example.com' },
  }));

  // Proxy inspects the request as it passes through
  px.onRequest('getUser', { method: 'GET', path: '/users/{id}' }).assert((req) => req.path === '/users/1');

  // Client sends request (flows through proxy to backend)
  api.request('getUser', { method: 'GET', path: '/users/1' });
  api.onResponse('getUser').assert((res) => res.code === 200);
});
```

A hook that only looks at a request does not hold it up: it goes on to the backend. The proxy can also **transform** messages, **add headers**, **mock selectively**, or **drop** requests. See the [Proxy Mode guide](/guide/proxy-mode) for all patterns.

## What's Next?

- [Core Concepts](/getting-started/core-concepts) — Understand components, protocols, hooks, and the execution model
- [Components Guide](/guide/components) — Learn about all component types
- [Proxy Mode](/guide/proxy-mode) — All proxy patterns (inspection, transformation, selective mocking)
- [HTTP Examples](/examples/http) — More HTTP testing patterns
