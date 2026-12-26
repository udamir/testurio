# Components

Components are the primary building blocks of Testurio tests. Each component represents a participant in a distributed system — a client sending requests, a server handling them, a message broker, or a database.

<!-- snippet
import { AsyncClient, AsyncServer, Client, DataSource, HttpProtocol, Publisher, Server, Subscriber, TestScenario, expect, testCase } from 'testurio';
import type { AsyncClientStepBuilder, AsyncServerStepBuilder, SubscriberStepBuilder } from 'testurio';
import { GrpcStreamProtocol } from '@testurio/protocol-grpc';
import { WebSocketProtocol } from '@testurio/protocol-ws';

interface UserApi {
  getUser: {
    request: { method: 'GET'; path: '/users/{id}' };
    response: { code: 200; body: { id: number; name: string } };
  };
  login: {
    request: { method: 'POST'; path: '/login'; body: { user: string } };
    response: { code: 200; body: { token: string } };
  };
  getProfile: {
    request: { method: 'GET'; path: '/profile'; headers: { Authorization: string } };
    response: { code: 200; body: { name: string } };
  };
}
interface ChatService {
  clientMessages: {
    ping: { seq: number };
    subscribe: { channel: string };
    join: { room: string; sessionId: string };
    new_order: { price: number; amount: number };
  };
  serverMessages: {
    pong: { seq: number; timestamp: number };
    notice: { text: string };
    order_confirm: { price: number; order_id: string };
  };
}
interface OrderTopics { 'order-created': { orderId: string; total: number } }
declare const authToken: string;
declare const backend: AsyncServerStepBuilder<WebSocketProtocol<ChatService>>;
-->

## The Three Roles

The `Server` and `AsyncServer` components serve **two distinct roles** depending on their configuration:

- **Mock** — Only `listenAddress` is set. The server handles requests directly using hooks (`.mockResponse()`, `.mockEvent()`). No real backend is involved.
- **Proxy** — Both `listenAddress` and `targetAddress` are set. The server forwards traffic to the backend while allowing hooks to inspect (`.assert()`), change (`.transform()`, `.proxy()`), mock selectively (`.mockResponse()`), or drop (`.drop()`) messages in flight.

Combined with `Client` / `AsyncClient` (which always sends requests to a target), these form the three roles at the heart of every Testurio test:

| Role       | Component               | Configuration                     |
| ---------- | ----------------------- | --------------------------------- |
| **Client** | `Client`, `AsyncClient` | `targetAddress` only              |
| **Mock**   | `Server`, `AsyncServer` | `listenAddress` only              |
| **Proxy**  | `Server`, `AsyncServer` | `listenAddress` + `targetAddress` |

This model works identically across all protocols — HTTP, gRPC, WebSocket, and TCP.

## Component Overview

| Component     | Protocol Type                       | Role                                       |
| ------------- | ----------------------------------- | ------------------------------------------ |
| `Client`      | Sync (HTTP, gRPC Unary)             | Sends requests to a target server          |
| `Server`      | Sync                                | Mock server or proxy                       |
| `AsyncClient` | Async (WebSocket, TCP, gRPC Stream) | Sends messages over persistent connections |
| `AsyncServer` | Async                               | Mock async server or proxy                 |
| `Publisher`   | MQ Adapter                          | Publishes messages to topics               |
| `Subscriber`  | MQ Adapter                          | Subscribes to and asserts on messages      |
| `DataSource`  | Direct SDK                          | Executes operations on databases/caches    |

## Client

Sends requests to a target server and checks the responses. Used with HTTP and gRPC unary calls.

```typescript
const client = new Client('api', {
  protocol: new HttpProtocol<UserApi>(),
  targetAddress: { host: 'localhost', port: 3000 },
});
```

| Option | Description |
|---|---|
| `protocol` | `HttpProtocol` or `GrpcUnaryProtocol` |
| `targetAddress` | `{ host, port }`, or a function that returns it when the component starts. Paths belong in the requests |
| `tls` | [TLS options](/api/core#tls) |
| `validation` | `{ validateRequests, validateResponses }`, see [Schema Validation](/guide/schema-validation) |
| `lifetime` | `'scenario'` (default), `'file'` or `'run'`: how long it [keeps running](/guide/kept-components) |

| Step | Description |
|---|---|
| `request(operation, data, traceId?)` | Send a request. `data` may be a function |
| `request(...).retry(predicate, options?)` | Send it again while the predicate returns `true`, see [Polling & Retry](/guide/polling-and-retry) |
| `onResponse(operation, traceId?)` | Handle the response. The step waits for it |
| `waitResponse(operation, traceId?)` | The same. Instead of the `traceId` it also takes `{ traceId?, strictOrder? }` |

```typescript
const getUser = testCase('get a user', (test) => {
  const api = test.use(client);

  api.request('getUser', { method: 'GET', path: '/users/1' });
  api.onResponse('getUser').assert((res) => res.code === 200);
});
```

## Server

A mock with `listenAddress` only, a proxy with `listenAddress` and `targetAddress`.

```typescript
// Mock server
const server = new Server('backend', {
  protocol: new HttpProtocol<UserApi>(),
  listenAddress: { host: 'localhost', port: 3000 },
});

// Proxy server
const proxy = new Server('gateway', {
  protocol: new HttpProtocol<UserApi>(),
  listenAddress: { host: 'localhost', port: 3001 },
  targetAddress: { host: 'localhost', port: 3000 },
});
```

| Option | Description |
|---|---|
| `protocol` | `HttpProtocol` or `GrpcUnaryProtocol` |
| `listenAddress` | Address to listen on. Port `0` takes a free port, which is in `server.address` after the start |
| `targetAddress` | Backend of a proxy |
| `tls`, `targetTls` | [TLS options](/api/core#tls) for the clients, and for the backend of a proxy (default: `tls`) |
| `validation` | `{ validateRequests, validateResponses }` |
| `lifetime` | `'scenario'` (default), `'file'` or `'run'`: how long it [keeps running](/guide/kept-components) |

| Step | Description |
|---|---|
| `onRequest(operation, route)` | Handle every matching request |
| `waitRequest(operation, route)` | Wait for a request. The route also takes `strictOrder` |
| `onResponse(operation, route)` | Handle the response of the backend, proxy only |

For HTTP the route is `{ method, path, matcher? }`. A gRPC server needs none.

Every `wait...()` step, also of the components below, accepts what arrived before it began. `strictOrder: true` makes that an error, see [Strict Order](/guide/matching-and-waiting#strict-order).

```typescript
const mockUser = testCase('mock a user', (test) => {
  test.use(client).request('getUser', { method: 'GET', path: '/users/1' });

  test
    .use(server)
    .onRequest('getUser', { method: 'GET', path: '/users/{id}' })
    .mockResponse((req) => ({ code: 200, body: { id: Number(req.params.id), name: 'Alice' } }));

  test.use(client).onResponse('getUser').assert((res) => res.body.name === 'Alice');
});
```

## AsyncClient

Sends and receives messages over a connection. Used with WebSocket, TCP and gRPC streams.

```typescript
const wsClient = new AsyncClient('ws-client', {
  protocol: new WebSocketProtocol<ChatService>(),
  targetAddress: { host: 'localhost', port: 8080 },
});
```

| Option | Description |
|---|---|
| `protocol` | `WebSocketProtocol`, `TcpProtocol` or `GrpcStreamProtocol` |
| `targetAddress` | Address of the server, or a function that returns it |
| `autoConnect` | `false` (default): the test calls `connect()`. `true`: connect at the start. An object: connect with these parameters |
| `tls` | [TLS options](/api/core#tls) |
| `validation` | `{ validateMessages, validateEvents }` |
| `lifetime` | `'scenario'` (default), `'file'` or `'run'`: how long it [keeps running](/guide/kept-components) |

| Step | Description |
|---|---|
| `connect(params?)` | Open the connection. `params` may be a function |
| `sendMessage(type, data)` | Send a message. `data` may be a function |
| `disconnect()` | Close the connection |
| `onEvent(type, { matcher? })` | Handle every event of this type |
| `waitEvent(type, { matcher?, strictOrder? })` | Wait for an event |
| `onDisconnect()` | Handle the end of the connection, before or after this step |
| `waitDisconnect({ matcher?, strictOrder? })` | Wait for the end of the connection |

```typescript
const pingPong = testCase('ping pong', (test) => {
  const ws = test.use(wsClient);

  ws.connect();
  ws.sendMessage('ping', { seq: 1 });
  ws.waitEvent('pong').timeout(2000).assert((event) => event.seq === 1);
});
```

### Connection Parameters

Pass them to `connect()`, as a function when they are known only while the test runs:

```typescript
const withToken = testCase('connect with a token', (test) => {
  test.use(wsClient).connect(() => ({
    headers: { Authorization: `Bearer ${authToken}` },
    query: { version: '2' },
  }));
});
```

Or let the component connect at its start:

```typescript
// WebSocket with headers
const wsAuto = new AsyncClient('ws-auto', {
  protocol: new WebSocketProtocol<ChatService>(),
  targetAddress: { host: 'localhost', port: 8080 },
  autoConnect: { headers: { Authorization: 'Bearer token' } },
});

// gRPC stream with metadata
const streamClient = new AsyncClient('grpc-client', {
  protocol: new GrpcStreamProtocol({ protoPath: 'chat.proto', serviceName: 'ChatService', methodName: 'Chat' }),
  targetAddress: { host: 'localhost', port: 50051 },
  autoConnect: { metadata: { authorization: 'Bearer token' } },
});
```

### Expected Disconnects

A connection that ends without a disconnect hook fails the test case, unless it ended without an error. `waitDisconnect()` and `onDisconnect()` get the reason:

```typescript
import { status } from '@grpc/grpc-js';

const refused = testCase('wrong key', (test) => {
  const stream = test.use(streamClient);

  stream.connect({ metadata: { 'api-key': 'wrong' } });
  stream.waitDisconnect({ matcher: (reason) => reason.code === status.UNAUTHENTICATED });
});
```

- `waitDisconnect()` needs an end, before or after the step began. With a `matcher` it needs one that the matcher accepts.
- `onDisconnect()` accepts the same, but does not fail when the connection stays open.

An end also fails the `waitEvent()` that is waiting at that moment. Steps after the next `connect()` go on with the new connection. Each end is for one `waitDisconnect()`: two steps need two ends.

### Connect Again

```typescript
const reconnect = testCase('connect again', (test) => {
  const ws = test.use(wsClient);

  ws.connect();
  ws.sendMessage('subscribe', { channel: 'updates' });
  ws.disconnect();
  ws.connect(); // a new connection
  ws.sendMessage('subscribe', { channel: 'updates' });
});
```

## Data from Earlier Steps

`request()`, `sendMessage()`, `sendEvent()`, `broadcast()`, `publish()`, `publishBatch()` and `connect()` take a value or a function. The function runs when its step runs, so it can use what an earlier step has received:

```typescript
let token: string;

const loginFirst = testCase('login, then profile', (test) => {
  const api = test.use(client);

  api.request('login', { method: 'POST', path: '/login', body: { user: 'admin' } });
  api.onResponse('login').assert('has a token', (res) => {
    token = res.body.token;
    return token !== '';
  });

  api.request('getProfile', () => ({
    method: 'GET' as const,
    path: '/profile' as const,
    headers: { Authorization: `Bearer ${token}` },
  }));
  api.onResponse('getProfile').assert((res) => res.code === 200);
});
```

### Many Messages of One Type

Matchers tell answers of the same type apart, in any order of arrival:

```typescript
const batch = testCase('batch orders', (test) => {
  const ws = test.use(wsClient);

  ws.connect();
  ws.sendMessage('new_order', { price: 1.9, amount: 4000 });
  ws.sendMessage('new_order', { price: 0.99, amount: 7000 });

  ws.waitEvent('order_confirm', { matcher: (event) => event.price === 1.9 })
    .assert((event) => expect(event.order_id).toBeDefined());
  ws.waitEvent('order_confirm', { matcher: (event) => event.price === 0.99 })
    .assert((event) => expect(event.order_id).toBeDefined());
});
```

See [Matching and Waiting](/guide/matching-and-waiting) for the rules.

## AsyncServer

A mock or a proxy for connections.

```typescript
const wsMock = new AsyncServer('ws-server', {
  protocol: new WebSocketProtocol<ChatService>(),
  listenAddress: { host: 'localhost', port: 8080 },
});
```

| Option | Description |
|---|---|
| `protocol` | `WebSocketProtocol`, `TcpProtocol` or `GrpcStreamProtocol` |
| `listenAddress` | Address to listen on. Port `0` takes a free port, see `server.address` |
| `targetAddress` | Backend of a proxy, or a function that [chooses it for each connection](/guide/proxy-mode) |
| `tls`, `targetTls` | [TLS options](/api/core#tls) for the clients, and for the backend of a proxy (default: `tls`) |
| `validation` | `{ validateMessages, validateEvents }` |
| `lifetime` | `'scenario'` (default), `'file'` or `'run'`: how long it [keeps running](/guide/kept-components) |

| Step | Description |
|---|---|
| `onConnection(linkId, { matcher? })` | Give a connection a name when it arrives |
| `waitConnection(linkId, { matcher?, strictOrder? })` | Wait for a connection that opens in this test case. For one that is open already use `onConnection()` |
| `onMessage(type, { linkId?, matcher? })` | Handle every message of a client |
| `waitMessage(type, { linkId?, matcher?, strictOrder? })` | Wait for a message |
| `sendEvent(linkId, type, data)` | Send an event to one connection |
| `broadcast(type, data)` | Send an event to all connections |
| `disconnect(linkId, reason?)` | End a connection, with `{ code, message }` where the protocol sends a reason |
| `onDisconnect(linkId, handler)` | Handle the end of a connection |
| `waitDisconnect(linkId, { strictOrder? })` | Wait for the end of a connection |
| `onEvent(type, { matcher? })`, `waitEvent(type, { matcher?, strictOrder? })` | Events of the backend, proxy only |
| `onBackendDisconnect({ matcher? })` | The backend may end connections with an error, proxy only |

A mock answers with `mockEvent()`. To send something without a message before it, give the connection a name:

```typescript
const greet = testCase('answer and send', (test) => {
  const ws = test.use(wsClient);
  const mock = test.use(wsMock);

  ws.connect();
  mock.onConnection('alice');
  mock.sendEvent('alice', 'notice', { text: 'Welcome' });
  ws.waitEvent('notice').assert((event) => event.text === 'Welcome');

  ws.sendMessage('ping', { seq: 1 });
  mock.onMessage('ping').mockEvent('pong', (message) => ({ seq: message.seq, timestamp: Date.now() }));
  ws.waitEvent('pong').assert((event) => event.seq === 1);
});
```

## Publisher

Publishes messages to Kafka, RabbitMQ or Redis Pub/Sub.

```typescript
import { KafkaAdapter } from '@testurio/adapter-kafka';

const kafka = new KafkaAdapter({ brokers: ['localhost:9092'] });

const publisher = new Publisher<OrderTopics>('order-pub', { adapter: kafka });
```

| Option | Description |
|---|---|
| `adapter` | Adapter of the message queue |
| `schema` | [Schemas](/guide/schema-validation#message-queues) of the topics |
| `codec` | Codec for the payloads, default JSON |
| `validation` | `{ validateMessages }` |

| Step | Description |
|---|---|
| `publish(topic, data, options?)` | Publish a message. `data` and `options` may be functions |
| `publishBatch(topic, messages)` | Publish several messages. `messages` are entries `{ payload, ...options }`, or a function that returns them |

```typescript
const publishes = testCase('publishes orders', (test) => {
  const pub = test.use(publisher);

  pub.publish('order-created', { orderId: 'ORD-1', total: 10 }, { key: 'ORD-1' });
  pub.publishBatch('order-created', [
    { payload: { orderId: 'ORD-2', total: 20 }, key: 'ORD-2' },
    { payload: { orderId: 'ORD-3', total: 30 }, key: 'ORD-3' },
  ]);
});
```

The options depend on the adapter:

| Adapter | Options |
|---|---|
| [Kafka](/api/adapter-kafka#publish-options) | `key`, `headers`, `partition`, `timestamp` |
| [RabbitMQ](/api/adapter-rabbitmq#publish-options) | `routingKey`, `headers`, `key`, `correlationId`, `replyTo`, `contentType`, `expiration` and more |
| [Redis Pub/Sub](/api/adapter-redis#keys-and-headers) | none, or `key` and `headers` with `envelope: true` |

A wrong name does not compile. It is also checked when the step runs, for example for data from a file: the step fails with `ERR_INVALID_OPTION`, and nothing of the batch is sent. The payload `undefined` is refused.

## Subscriber

Receives messages and checks them. One adapter can serve publishers and subscribers.

```typescript
const subscriber = new Subscriber<OrderTopics>('order-sub', { adapter: kafka });
```

| Option | Description |
|---|---|
| `adapter` | Adapter of the message queue |
| `schema`, `codec`, `validation` | As for `Publisher` |
| `autoSubscribe` | `true` (default): subscribe to the topics of all hooks before the first step. `false`: the test calls `subscribe()` |

| Step | Description |
|---|---|
| `onMessage(topic, { matcher? })` | Handle every message |
| `waitMessage(topic, { matcher?, strictOrder? })` | Wait for a message |
| `waitMessageFrom(topics, { matcher?, strictOrder? })` | Wait for a message of one of several topics |
| `subscribe(topic?, params?)`, `unsubscribe(topic?)` | Subscribe while the test runs. Without a topic: all topics of the hooks |

```typescript
const order = testCase('order is published', (test) => {
  test.use(publisher).publish('order-created', { orderId: 'ORD-123', total: 99.99 });

  test.use(subscriber)
    .waitMessage('order-created')
    .assert('order id', (message) => message.payload.orderId === 'ORD-123');
});
```

A message has these fields:

| Field | Description |
|---|---|
| `topic` | The topic that the message was published to, never a pattern |
| `payload` | The decoded message |
| `metadata` | What the broker tells about it, see [Kafka](/api/adapter-kafka#received-messages), [RabbitMQ](/api/adapter-rabbitmq#received-messages) and [Redis](/api/adapter-redis#received-messages) |
| `key`, `headers` | When the message has them. On Redis only with `envelope: true` |
| `timestamp` | In milliseconds, when the message has one. On Redis only with `envelope: true` |

Each test case has a subscription of its own. Hooks of a `Subscriber` belong in a test case, not in `init()` or `stop()`.

### Patterns

RabbitMQ with a topic exchange and Redis with `usePatterns: true` can subscribe to patterns. How a pattern is written depends on the broker, see [RabbitMQ](/api/adapter-rabbitmq#topics) and [Redis](/api/adapter-redis#redispubsubadapter).

```typescript
import { RabbitMQAdapter } from '@testurio/adapter-rabbitmq';

interface EventTopics {
  'orders.created': { orderId: string };
  'orders.shipped': { orderId: string; trackingId: string };
}

const rabbit = new RabbitMQAdapter({ url: 'amqp://localhost:5672', exchange: 'events' });
const eventPub = new Publisher<EventTopics>('event-pub', { adapter: rabbit });
const events = new Subscriber<EventTopics>('events', { adapter: rabbit });

const patterns = testCase('order events', (test) => {
  const sub = test.use(events);

  sub.onMessage('orders.*').assert('has an order', (message) => message.payload.orderId !== '');
  sub.onMessage('orders.shipped').assert('has a tracking id', (message) => message.payload.trackingId !== '');

  test.use(eventPub).publish('orders.shipped', { orderId: 'ORD-1', trackingId: 'T-1' });
  sub.waitMessage('orders.*').assert('is shipped', (message) => message.topic === 'orders.shipped');
});
```

- Every `onMessage()` hook whose topic or pattern fits gets the message once, in any order of declaration. One wait step gets it as well.
- With `autoSubscribe: false`, `subscribe('orders.*')` is enough for a hook for `orders.created`. When the test case has subscribed to `orders.created` itself, that subscription decides.
- A hook for a pattern needs a subscription to the same pattern. `subscribe('orders.#')` does not serve a hook for `orders.*`.

With a schema see [Schema Validation](/guide/schema-validation#patterns), for the types [Type Safety](/guide/type-safety#patterns).

## DataSource

Provides direct SDK access to databases and caches (Redis, PostgreSQL, MongoDB, ClickHouse). You work with the client of the driver.

```typescript
import { RedisAdapter } from '@testurio/adapter-redis';

const redis = new DataSource('cache', {
  adapter: new RedisAdapter({ host: 'localhost', port: 6379 }),
});
```

With the option `lifetime` it stays connected for [several scenarios](/guide/kept-components).

| Step | Description |
|---|---|
| `exec(description?, fn)` | Run a function with the client of the driver. Its result goes to `assert()` and `retry()` |

```typescript
const cached = testCase('cache test', (test) => {
  const cache = test.use(redis);

  // Setup
  cache.exec('seed data', async (client) => {
    await client.set('user:1', JSON.stringify({ name: 'Alice' }));
  });

  // Assert
  cache.exec('verify', async (client) => client.get('user:1'))
    .assert('should be cached', (data) => data !== null);
});
```

`fn` gets the client and `{ signal }`, which is aborted when the step ends at its time limit. Set the limit with `.timeout(ms)`, and wait for a value with [`.retry()`](/guide/polling-and-retry).
