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
```

An object is sent as JSON. For another format set the `Content-Type` header.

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
import { describe, expect, it } from 'vitest';

describe('User API', () => {
  it('gets a user', async () => {
    const result = await scenario.run(getUser);
    expect(result.passed, result.testCases[0]?.error ?? result.error).toBe(true);
  });

  it('creates a user', async () => {
    const result = await scenario.run(createUser);
    expect(result.passed, result.testCases[0]?.error ?? result.error).toBe(true);
  });
});
```
