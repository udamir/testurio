# HTTP Examples

## Setup

All examples on this page use this service, its mock and its client:

```typescript
import { Client, HttpProtocol, Server, TestScenario, testCase } from 'testurio';

interface User {
  id: number;
  name: string;
  email: string;
}

interface UserApi {
  getUser: {
    request: { method: 'GET'; path: '/users/{id}' };
    response: { code: 200; body: User };
  };
  createUser: {
    request: { method: 'POST'; path: '/users'; body: { name: string; email: string } };
    response: { code: 201; body: User };
  };
  deleteUser: {
    request: { method: 'DELETE'; path: '/users/{id}' };
    response: { code: 204; body?: never };
  };
  getStatus: {
    request: { method: 'GET'; path: '/status' };
    response: { code: 200 | 503; body: { ready: boolean } };
  };
}

const server = new Server('backend', {
  protocol: new HttpProtocol<UserApi>(),
  listenAddress: { host: 'localhost', port: 3000 },
});

const client = new Client('api', {
  protocol: new HttpProtocol<UserApi>(),
  targetAddress: { host: 'localhost', port: 3000 },
});

const scenario = new TestScenario({ name: 'User API', components: [server, client] });
```

## GET Request

```typescript
const getUser = testCase('get a user', (test) => {
  const api = test.use(client);
  const mock = test.use(server);

  api.request('getUser', { method: 'GET', path: '/users/1' });

  mock.onRequest('getUser', { method: 'GET', path: '/users/{id}' }).mockResponse((req) => ({
    code: 200,
    body: { id: Number(req.params.id), name: 'Alice', email: 'alice@example.com' },
  }));

  api.onResponse('getUser').assert((res) => res.body.name === 'Alice');
});

const result = await scenario.run(getUser);
if (!result.passed) process.exitCode = 1;
```

`req.params` has the values of the `{name}` parts of the path.

## POST Request

```typescript
const createUser = testCase('create a user', (test) => {
  const api = test.use(client);
  const mock = test.use(server);

  api.request('createUser', {
    method: 'POST',
    path: '/users',
    body: { name: 'Bob', email: 'bob@example.com' },
  });

  mock.onRequest('createUser', { method: 'POST', path: '/users' }).mockResponse((req) => ({
    code: 201,
    body: { id: 2, ...req.body },
  }));

  api.onResponse('createUser').assert((res) => res.code === 201 && res.body.name === 'Bob');
});

const created = await scenario.run(createUser);
if (!created.passed) process.exitCode = 1;
```

An object is sent as JSON. For another format set the `Content-Type` header.

## Forms and Files

`FormData`, `URLSearchParams`, `Blob`, `File`, `ArrayBuffer`, typed arrays and `ReadableStream` are sent as `fetch()` sends them, by a client and by a mock, with their own `Content-Type`:

```typescript
interface FileApi {
  upload: {
    request: { method: 'POST'; path: '/files'; headers?: Record<string, string>; body: FormData };
    response: { code: 201; body: { size: number } };
  };
}

const files = new Client('files', {
  protocol: new HttpProtocol<FileApi>(),
  targetAddress: { host: 'localhost', port: 3001 },
});

const storage = new Server('storage', {
  protocol: new HttpProtocol<FileApi>(),
  listenAddress: { host: 'localhost', port: 3001 },
});

const upload = testCase('upload a picture', (test) => {
  const form = new FormData();
  form.set('album', 'holidays');
  form.set('picture', new File(['...'], 'beach.png', { type: 'image/png' }));

  test.use(files).request('upload', { method: 'POST', path: '/files', body: form });

  test
    .use(storage)
    .onRequest('upload', { method: 'POST', path: '/files' })
    .assert('has the album', async ({ headers, body }) => {
      // The body has arrived as bytes. Node parses them
      const type = headers?.['content-type'] ?? '';
      const received = await new Response(new Uint8Array(body), { headers: { 'content-type': type } }).formData();
      return received.get('album') === 'holidays';
    })
    .mockResponse(({ body }) => ({ code: 201, body: { size: body.length } }));

  test.use(files).onResponse('upload').assert((res) => res.code === 201);
});
```

The rules are in the [API reference](/api/core#bodies).

## Several Assertions

```typescript
const details = testCase('check the user', (test) => {
  test.use(client).request('getUser', { method: 'GET', path: '/users/1' });

  test
    .use(server)
    .onRequest('getUser', { method: 'GET', path: '/users/{id}' })
    .mockResponse(() => ({ code: 200, body: { id: 1, name: 'Alice', email: 'alice@example.com' } }));

  test
    .use(client)
    .onResponse('getUser')
    .assert('status is 200', (res) => res.code === 200)
    .assert('name is correct', (res) => res.body.name === 'Alice')
    .assert('has an email', (res) => res.body.email.includes('@'));
});

const checked = await scenario.run(details);
if (!checked.passed) process.exitCode = 1;
```

## Slow Server

```typescript
const slow = testCase('slow answer', (test) => {
  const api = test.use(client);
  const mock = test.use(server);

  api.request('getUser', { method: 'GET', path: '/users/1' });

  mock
    .onRequest('getUser', { method: 'GET', path: '/users/{id}' })
    .delay(100)
    .mockResponse(() => ({ code: 200, body: { id: 1, name: 'Alice', email: 'alice@example.com' } }));

  api.onResponse('getUser').assert((res) => res.code === 200);
});

const answered = await scenario.run(slow);
if (!answered.passed) process.exitCode = 1;
```

A client waits up to 30 s for a response. Change it with `new HttpProtocol({ timeout: 2000 })`, or for one request with `timeout` in its data.

## Polling Until Ready

`.retry(predicate)` sends the request again while the predicate returns `true`. The mock counts its calls, so that its answer changes:

```typescript
let calls = 0;

const untilReady = testCase('wait until ready', (test) => {
  const api = test.use(client);
  const mock = test.use(server);

  mock.onRequest('getStatus', { method: 'GET', path: '/status' }).mockResponse(() => {
    calls += 1;
    return calls < 3 ? { code: 503, body: { ready: false } } : { code: 200, body: { ready: true } };
  });

  // Defaults: timeout 5000 ms, interval 1000 ms
  api
    .request('getStatus', { method: 'GET', path: '/status' })
    .retry((res) => !res.body.ready, { timeout: 3000, interval: 50 });

  api.onResponse('getStatus').assert((res) => res.code === 200);
});

const ready = await scenario.run(untilReady);
if (!ready.passed) process.exitCode = 1;
```

After the timeout the step fails with a `RetryTimeoutError`. See [Polling & Retry](/guide/polling-and-retry).

## Schemas from OpenAPI

```bash
testurio generate openapi.yaml -o ./generated/petstore.schema.ts
```

```typescript
import { operations } from './generated/petstore.schema';

const petStore = new Server('pet-store', {
  protocol: new HttpProtocol({ schema: operations }),
  listenAddress: { host: 'localhost', port: 3100 },
});
```

Requests and responses are then checked at run time. See [CLI](/guide/cli).

## Using with Vitest

```typescript
import { scenarioTests } from '@testurio/vitest';
import { describe } from 'vitest';

describe('User API', () => {
  scenarioTests(scenario, [getUser, createUser]);
});
```

Each test case is a test of its own. See [Test Runner](/guide/test-runner), also for tests that are written with Vitest from the start.
