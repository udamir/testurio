# Hooks & Mocking

Hooks intercept, check, change and answer the messages that flow through components.

<!-- snippet
import { AsyncClient, AsyncServer, Client, HttpProtocol, Server, Subscriber, testCase } from 'testurio';
import type { AsyncClientStepBuilder, AsyncServerStepBuilder, SubscriberStepBuilder, SyncClientStepBuilder, SyncServerStepBuilder } from 'testurio';
import { GrpcUnaryProtocol } from '@testurio/protocol-grpc';
import { WebSocketProtocol } from '@testurio/protocol-ws';

declare const grpcMock: SyncServerStepBuilder<GrpcUnaryProtocol>;
declare const api: SyncClientStepBuilder<HttpProtocol<UserApi>>;
declare const mock: SyncServerStepBuilder<HttpProtocol<UserApi>>;
declare const proxy: SyncServerStepBuilder<HttpProtocol<UserApi>>;
declare const ws: AsyncClientStepBuilder<WebSocketProtocol<EchoService>>;
declare const wsMock: AsyncServerStepBuilder<WebSocketProtocol<EchoService>>;
declare const sub: SubscriberStepBuilder<{ 'orders.created': { orderId: string } }>;

interface User { id: number; name: string }
interface UserApi {
  getUser: {
    request: { method: 'GET'; path: '/users/{id}'; headers?: Record<string, string | string[]> };
    response: { code: 200; body: User };
  };
  createUser: {
    request: { method: 'POST'; path: '/users'; body: { name: string } };
    response: { code: 201; body: User };
  };
  deleteUser: {
    request: { method: 'DELETE'; path: '/users/{id}' };
    response: { code: 204 };
  };
}
interface EchoService {
  clientMessages: { ping: { seq: number } };
  serverMessages: { pong: { seq: number; timestamp: number } };
}
-->

## How Hooks Work

1. Inside `testCase()` you call builder methods like `onRequest()`, `onResponse()` or `onMessage()` to declare hooks.
2. Before the first step runs, all hooks are registered on their components.
3. When a message arrives, its matching hooks run.
4. At the end of the test case its hooks are removed.

So a mock is always in place before the request is sent, wherever it stands in the test case.

## Hook vs Wait

| Pattern | Methods | Blocking | Use Case |
|---------|---------|----------|----------|
| `onX` | `onRequest`, `onResponse`, `onMessage`, `onEvent` | No, except `onResponse` | Handle a message whenever it arrives |
| `waitX` | `waitRequest`, `waitResponse`, `waitMessage`, `waitEvent` | Yes | Go on only after the message has arrived, before the step or during it |

```typescript
// Runs for every request of this route
mock.onRequest('getUser', { method: 'GET', path: '/users/{id}' })
  .mockResponse(() => ({ code: 200, body: { id: 1, name: 'Alice' } }));

// The test case goes on when the request has arrived
mock.waitRequest('getUser', { method: 'GET', path: '/users/{id}' })
  .timeout(2000)
  .assert((req) => req.params.id === '1');
```

Which hook gets a message when several match, and how to [test the order](/guide/matching-and-waiting#strict-order) of messages, is described in [Matching and Waiting](/guide/matching-and-waiting).

## Routes of HTTP Hooks

An HTTP request has no operation name. A hook of a `Server` therefore names the method and the path:

```typescript
mock.onRequest('getUser', { method: 'GET', path: '/users/{id}' });   // every user
mock.onRequest('getUser', { method: 'GET', path: '/users/99' });     // user 99 only
mock.onRequest('createUser', {
  method: 'POST',
  path: '/users',
  matcher: (req) => req.body.name === 'Alice',
});
```

They may be left out only when the protocol has a [schema](/guide/schema-validation) that tells the route. Without one the call throws `ERR_UNKNOWN_OPERATION`.

## Handler Methods

Handlers are chained and run in the order in which they are written.

### `.assert(fn)` / `.assert(description, fn)`

Check the payload. The predicate fails the test case when it throws or returns `false`, `0`, `NaN`, `null`, `""` or `0n`. Returning nothing passes.

```typescript
api.onResponse('getUser')
  .assert((res) => res.code === 200)
  .assert('user has a name', (res) => res.body.name !== '');
```

Use [`expect()`](/guide/expect) inside the predicate for messages with the expected and the received value:

```typescript
import { expect } from 'testurio';

api.onResponse('getUser').assert((res) => {
  expect(res.code).toBe(200);
  expect(res.body).toMatchObject({ id: 1 });
});
```

### `.mockResponse(fn)` / `.mockResponse(description, fn)`

Answer the request. **`Server` only.** The function may be `async`.

```typescript
mock.onRequest('getUser', { method: 'GET', path: '/users/{id}' }).mockResponse((req) => ({
  code: 200,
  body: { id: Number(req.params.id), name: 'Alice' },
}));

mock.onRequest('createUser', { method: 'POST', path: '/users' }).mockResponse((req) => ({
  code: 201,
  body: { id: 2, name: req.body.name },
}));
```

### `.mockEvent(eventType, fn)` / `.mockEvent(eventType, description, fn)`

Send an event back to the client that sent the message. **`AsyncServer` only.**

```typescript
wsMock.onMessage('ping').mockEvent('pong', (msg) => ({
  seq: msg.seq,
  timestamp: Date.now(),
}));
```

`mockResponse()`, `mockEvent()` and `drop()` end the chain. A handler after one of them would never run, so it throws `ERR_HANDLER_AFTER_ANSWER`.

### `.transform(fn)` / `.transform(description, fn)`

Change the message for the handlers after it. In a proxy the result is what the other side gets, so it must be a message that the service allows. Without a `return` the test case fails with [`ERR_INVALID_ANSWER`](/api/errors#err_invalid_answer).

```typescript
proxy.onRequest('createUser', { method: 'POST', path: '/users' }).transform((req) => ({
  ...req,
  body: { name: req.body.name.trim() },
}));
```

Nothing is sent on after a hook of a `Client` or `AsyncClient`. There `transform()` may return any value: `.transform((res) => res.code).assert((code) => code === 200)`.

### `.delay(ms)` / `.delay(description, ms)`

Wait before the next handler, for example to test a timeout. `ms` may be a function that returns the number.

```typescript
mock.onRequest('getUser', { method: 'GET', path: '/users/{id}' })
  .delay(500)
  .mockResponse(() => ({ code: 200, body: { id: 1, name: 'Alice' } }));
```

### `.drop()`

Give no answer. An HTTP server closes the connection, a proxy does not forward the message.

```typescript
proxy.onRequest('deleteUser', { method: 'DELETE', path: '/users/{id}' }).drop();
```

A gRPC client gets the status `CANCELLED`. A lost connection has the status `UNAVAILABLE`, which many clients answer with a retry. Send it yourself to test that:

```typescript
import { status } from '@grpc/grpc-js';

grpcMock.onRequest('GetUser').mockResponse(() => ({ code: status.UNAVAILABLE }));
```

### `.proxy(fn?)`

Forward the message to the backend, changed by `fn` when there is one. It needs a component with a `targetAddress`. A proxy forwards by itself, so `.proxy()` without a function is needed only to override a mock of `init()`.

```typescript
proxy.onRequest('getUser', { method: 'GET', path: '/users/{id}' }).proxy((req) => ({
  ...req,
  headers: { ...req.headers, 'x-trace-id': '123' },
}));
```

### `.validate()` / `.validate(schema)`

Check the whole request, response or message against the schema of the protocol, or against your own. The handlers after it get the message, not the result of the schema. After `.validate(schema)` it has the type that the schema accepts. See [Validation in a Step](/guide/schema-validation#validation-in-a-step).

```typescript
import { z } from 'zod';

const UserResponse = z.object({
  code: z.literal(200),
  body: z.object({ id: z.number(), name: z.string() }),
});

api.onResponse('getUser').validate(UserResponse);
```

### `.timeout(ms)`

The limit of a step that waits. The default is 5000 ms.

```typescript
ws.waitEvent('pong')
  .timeout(10_000)
  .assert((msg) => msg.seq === 1);
```

To wait until an endpoint *converges* to an expected state, see [Polling & Retry](/guide/polling-and-retry).

## Handlers per Component

| Handler | `Client` | `Server` | `AsyncClient` | `AsyncServer` | `Subscriber` | `DataSource` |
|---|---|---|---|---|---|---|
| `assert` | yes | yes | yes | yes | yes | yes |
| `validate` | yes | yes | yes | yes | yes | |
| `transform` | yes | yes | yes | yes | yes | |
| `timeout` | yes | wait steps | wait steps | wait steps | wait steps | yes |
| `drop` | | yes | | yes | yes | |
| `delay`, `proxy` | | yes | | yes | | |
| `mockResponse` | | yes | | | | |
| `mockEvent`, `link` | | | | yes | | |
| `retry` | on `request()` | | | | | yes |

Messages of a `Subscriber` have the content in `payload`:

```typescript
sub.waitMessage('orders.created').assert('order 7', (msg) => msg.payload.orderId === '7');
```

## Answers That Change

A mock answers every request that it matches. For "500 first, then 200" count the calls in a variable outside of the test case:

```typescript
interface HealthApi {
  health: {
    request: { method: 'GET'; path: '/health' };
    response: { code: 200; body: { ready: true } } | { code: 500; body: { error: string } };
  };
}

const server = new Server('backend', {
  protocol: new HttpProtocol<HealthApi>(),
  listenAddress: { host: 'localhost', port: 3000 },
});

const client = new Client('api', {
  protocol: new HttpProtocol<HealthApi>(),
  targetAddress: { host: 'localhost', port: 3000 },
});

let calls = 0;

const recovers = testCase('recovers after one failure', (test) => {
  const api = test.use(client);

  test
    .use(server)
    .onRequest('health', { method: 'GET', path: '/health' })
    .mockResponse(() => {
      calls++;
      return calls === 1
        ? { code: 500, body: { error: 'starting' } }
        : { code: 200, body: { ready: true } };
    });

  api.request('health', { method: 'GET', path: '/health' }).retry((res) => res.code !== 200, { interval: 100 });
  api.onResponse('health').assert('is ready', (res) => res.code === 200);
});
```

A second mock for the same route would never be asked: the first one answers every call, and the result has the warning `WARN_UNREACHABLE_MOCK`. The counter keeps its value between runs of the test case; reset it in the test when a test case runs more than once.
