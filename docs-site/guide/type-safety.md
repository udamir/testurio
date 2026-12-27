# Type Safety

A protocol gets a description of your service as a TypeScript type or as a schema. The steps from `test.use(component)` are then typed: operations, requests, responses, messages, path parameters and topics. What the compiler does not check is [listed below](#what-only-the-test-run-finds).

<!-- snippet
import { AsyncClient, AsyncServer, Client, HttpProtocol, Publisher, Server, Subscriber, TestScenario, testCase } from 'testurio';
import type { AsyncClientStepBuilder, AsyncServerStepBuilder, PublisherStepBuilder, SubscriberStepBuilder, SyncClientStepBuilder, SyncServerStepBuilder } from 'testurio';
import { KafkaAdapter } from '@testurio/adapter-kafka';
import { GrpcUnaryProtocol } from '@testurio/protocol-grpc';
import { WebSocketProtocol } from '@testurio/protocol-ws';

declare const dynamicName: string;
declare const traceId: string;
-->

## Three Modes

| Mode | Declaration | Names and payloads | Validation while the test runs |
|---|---|---|---|
| **Loose** | `new HttpProtocol()` | any name, `unknown` | no |
| **Service type** | `new HttpProtocol<UserApi>()` | from `UserApi` | no |
| **Schema** | `new HttpProtocol({ schema })` | from the schema | yes |

Components of one scenario can use different modes.

## HTTP and gRPC Unary

A service type has a `request` and a `response` for each operation:

```typescript
interface UserApi {
  getUser: {
    request: { method: 'GET'; path: '/users/{id}' };
    response: { code: 200; body: { id: number; name: string } };
  };
  createUser: {
    request: { method: 'POST'; path: '/users'; body: { name: string } };
    response: { code: 201; body: { id: number; name: string } };
  };
  deleteUser: {
    request: { method: 'DELETE'; path: '/users/{id}'; headers?: Record<string, string | string[]> };
    response: { code: 204 };
  };
}

const client = new Client('api', {
  protocol: new HttpProtocol<UserApi>(),
  targetAddress: { host: 'localhost', port: 3000 },
});

const tc = testCase('typed steps', (test) => {
  const api = test.use(client);

  api.request('getUser', { method: 'GET', path: '/users/1' });
  api.onResponse('getUser').assert((res) => res.body.name === 'Alice');

  // @ts-expect-error no such operation
  api.request('getUserr', { method: 'GET', path: '/users/1' });
  // @ts-expect-error wrong method
  api.request('getUser', { method: 'POST', path: '/users/1' });
  // @ts-expect-error no such field
  api.onResponse('getUser').assert((res) => res.body.naem === 'Alice');
});
```

Only fields of the service type are known. Add `headers`, `query` or `body` to the request or response when a test uses them.

A body may be a `FormData`, a `URLSearchParams` or another [body of the web platform](/api/core#bodies). Handlers then get the type that arrives, for example `Uint8Array` for a `FormData`, and `string | undefined` for a `URLSearchParams`, which can be empty.

### Path Parameters

A path with `{param}` accepts every text at this place:

```typescript
declare const api: SyncClientStepBuilder<HttpProtocol<UserApi>>;
declare const mock: SyncServerStepBuilder<HttpProtocol<UserApi>>;

api.request('getUser', { method: 'GET', path: '/users/abc-123' });
// @ts-expect-error a part of the path is missing
api.request('getUser', { method: 'GET', path: '/users' });
```

A handler of the server gets the values in `params`:

```typescript
mock.onRequest('getUser', { method: 'GET', path: '/users/{id}' }).mockResponse((req) => ({
  code: 200,
  body: { id: Number(req.params.id), name: 'Alice' },
}));
```

### Timeout of One Request

Every request of a `Client` also takes `timeout`, the limit in ms for this request, instead of the one of the protocol. It is not sent to the server:

```typescript
api.request('getUser', { method: 'GET', path: '/users/1', timeout: 500 });
```

If your service type has a field `timeout` of its own, that one stays as it is.

### Several Responses

With literal codes TypeScript knows the body that belongs to a code:

```typescript
interface AuthApi {
  login: {
    request: { method: 'POST'; path: '/login'; body: { user: string; pass: string } };
    response:
      | { code: 200; body: { token: string } }
      | { code: 401; body: { error: string } };
  };
}

declare const auth: SyncClientStepBuilder<HttpProtocol<AuthApi>>;

auth.onResponse('login').assert((res) => (res.code === 200 ? res.body.token !== '' : res.body.error !== ''));
```

### gRPC

The operations are the methods of the service, and the message is always in `payload`:

```typescript
interface UserService {
  GetUser: {
    request: { payload: { user_id: number } };
    response: { payload: { id: number; name: string } };
  };
}

const grpcClient = new Client('grpc', {
  protocol: new GrpcUnaryProtocol<UserService>({
    protoPath: 'proto/user.proto',
    serviceName: 'user.v1.UserService',
  }),
  targetAddress: { host: 'localhost', port: 50051 },
});
```

## WebSocket, TCP and gRPC Streams

`clientMessages` are the messages from the client to the server, `serverMessages` those from the server to the client:

```typescript
interface ChatService {
  clientMessages: {
    join: { roomId: string; userId: string };
    message: { text: string };
  };
  serverMessages: {
    joined: { roomId: string; success: boolean };
    message: { userId: string; text: string; timestamp: number };
  };
}

declare const ws: AsyncClientStepBuilder<WebSocketProtocol<ChatService>>;
declare const wsMock: AsyncServerStepBuilder<WebSocketProtocol<ChatService>>;

ws.sendMessage('join', { roomId: 'general', userId: 'alice' });
ws.waitEvent('message').assert((event) => event.timestamp > 0);
wsMock.onMessage('join').mockEvent('joined', (message) => ({ roomId: message.roomId, success: true }));

// @ts-expect-error a message of the server
ws.sendMessage('joined', { roomId: 'general', success: true });
```

`TcpProtocol` and `GrpcStreamProtocol` take the same form.

## Message Queues

`Publisher` and `Subscriber` take a type with the payload of each topic:

```typescript
interface OrderTopics {
  'order-created': { orderId: string; total: number };
  'order-shipped': { orderId: string; trackingNumber: string };
}

const kafka = new KafkaAdapter({ brokers: ['localhost:9092'] });
const publisher = new Publisher<OrderTopics>('order-pub', { adapter: kafka });
const subscriber = new Subscriber<OrderTopics>('order-sub', { adapter: kafka });

const order = testCase('order', (test) => {
  const pub = test.use(publisher);

  pub.publish('order-created', { orderId: 'ORD-1', total: 99.99 }, { key: 'ORD-1' });
  // @ts-expect-error trackingNumber is missing
  pub.publish('order-shipped', { orderId: 'ORD-1' });
  // @ts-expect-error no such option of Kafka
  pub.publish('order-created', { orderId: 'ORD-1', total: 99.99 }, { routingKey: 'eu' });

  test
    .use(subscriber)
    .waitMessage('order-created')
    .assert((message) => message.payload.total > 0 && message.metadata.partition === 0);
});
```

Options, headers and `metadata` have the types of the adapter. A payload can be `null` only when the topic allows it: `users: { name: string } | null`.

### Patterns

A [pattern](/guide/components#patterns) needs no entry of its own. The message has one of the topics that match, and `message.topic` decides about the payload:

```typescript
import { RabbitMQAdapter } from '@testurio/adapter-rabbitmq';

interface EventTopics {
  'orders.created': { orderId: string };
  'orders.shipped': { orderId: string; trackingId: string };
  users: { name: string };
}

const rabbit = new RabbitMQAdapter({ url: 'amqp://localhost:5672', exchange: 'events' });
const events = new Subscriber<EventTopics>('events', { adapter: rabbit });

const anyOrder = testCase('any order event', (test) => {
  test
    .use(events)
    .waitMessage('orders.*')
    .assert((message) => {
      if (message.topic === 'orders.shipped') return message.payload.trackingId !== '';
      return message.payload.orderId !== '';
    });

  // @ts-expect-error no topic matches
  test.use(events).waitMessage('ordres.*');
  // @ts-expect-error Kafka has no patterns
  test.use(subscriber).waitMessage('order-*');
});
```

For topics with a variable part declare a family:

```typescript
interface TenantTopics {
  [topic: `orders.${string}`]: { orderId: string };
}

const tenants = new Publisher<TenantTopics>('tenants', { adapter: rabbit });

const forTenant = testCase('order of a tenant', (test) => {
  test.use(tenants).publish('orders.eu', { orderId: 'ORD-1' });
});
```

On a fanout or headers exchange every hook gets every message, so `message.topic` is a `string` and the payload is the one of any topic.

### Types for Variables and Functions

In a type of your own name the adapter as well. Without it no option compiles:

```typescript
import type { TestCaseBuilder } from 'testurio';

function publishOrder(test: TestCaseBuilder, pub: Publisher<OrderTopics, KafkaAdapter>, orderId: string) {
  test.use(pub).publish('order-created', { orderId, total: 10 }, { key: orderId });
}
```

The same holds for `Subscriber<OrderTopics, KafkaAdapter>`, for `PublisherStepBuilder` and `SubscriberStepBuilder`, and for `class ShopPublisher extends Publisher<OrderTopics, KafkaAdapter>`. The type of a received message is `HookMessage<OrderTopics, KafkaAdapter, 'order-created'>`. A function for any topic takes a check of the whole message:

```typescript
import type { HookMessage } from 'testurio';

function waitFor<K extends keyof OrderTopics>(
  test: TestCaseBuilder,
  topic: K,
  check: (message: HookMessage<OrderTopics, KafkaAdapter, K>) => boolean
) {
  test.use(subscriber).waitMessage(topic).assert(check);
}

const withHelpers = testCase('order with helpers', (test) => {
  publishOrder(test, publisher, 'ORD-2');
  waitFor(test, 'order-created', (message) => message.payload.total === 10);
});
```

RabbitMQ has a type for each kind of exchange, for example `RabbitMQAdapter<'topic'>`, and `RabbitMQAdapter<'queue'>` without one. Redis has `RedisPubSubAdapter<Envelope, Patterns>`, for example `RedisPubSubAdapter<false, true>` with `usePatterns: true`. Without these arguments a variable of the type `RabbitMQAdapter` or `RedisPubSubAdapter` has no patterns:

```typescript
import { RedisPubSubAdapter, type RedisPubSubSettings } from '@testurio/adapter-redis';
import type { RabbitMQAdapterConfig } from '@testurio/adapter-rabbitmq';

let redis: RedisPubSubAdapter<false, true>;
redis = new RedisPubSubAdapter({ host: 'localhost', usePatterns: true });

const topicRabbit = new RabbitMQAdapter<'topic'>({
  url: 'amqp://localhost:5672',
  exchange: process.env.EXCHANGE ?? 'events',
});

// Configs with fields of your own
interface ShopRabbitConfig extends RabbitMQAdapterConfig {
  team: string;
}
interface ShopRedisConfig extends RedisPubSubSettings<false, true> {
  host: string;
  usePatterns: true;
}
```

An error with `AdapterTypeNeeded` says that the compiler does not know the adapter. This also happens when an ES module uses an adapter from a CommonJS file. Give the type: `new Publisher<OrderTopics, typeof adapter>(...)`.

### Adapter Chosen at Run Time

Give the type of the variable. Options and fields compile when all adapters have them:

```typescript
const adapter = process.env.BROKER === 'rabbit' ? rabbit : kafka;
const anyBroker = new Publisher<OrderTopics, typeof adapter>('any-broker', { adapter });

const onAnyBroker = testCase('order on any broker', (test) => {
  test.use(anyBroker).publish('order-created', { orderId: 'ORD-1', total: 5 }, { key: 'ORD-1' });
  // @ts-expect-error RabbitMQ has no partitions
  test.use(anyBroker).publish('order-created', { orderId: 'ORD-1', total: 5 }, { partition: 1 });
});
```

## What Only the Test Run Finds

- The name and the payload of `mockEvent()`. A wrong payload is found only with a schema.
- The context in the matchers of `onConnection()` and `waitConnection()`: its type is `unknown`.
- The route of a server hook, `{ method, path }`, when it does not belong to its operation.
- A message for a pattern whose topic is not declared. The type shows a declared topic; only a [schema](/guide/schema-validation#patterns) checks the data.
- An option that is `undefined`, such as `{ routingKey: properties.replyTo }` when the request has no `replyTo`. It counts as not given. `exactOptionalPropertyTypes` in the tsconfig finds it.
- `.validate()` without an argument in a component without a schema.
- An empty list of `brokers`, and a wrong URL.
- `exchangeType` without `exchange` in a variable of the type `RabbitMQAdapterConfig`, and a missing `host` in one of the type `RedisPubSubAdapterConfig`.
- On Redis a pattern with `?` next to `*` or `[ab]`: its payload can be the one of more topics than those that fit.

## Schemas

A schema gives the same types and also checks the messages while the test runs:

```typescript
import { z } from 'zod';

const userApiSchema = {
  getUser: {
    request: z.object({ method: z.literal('GET'), path: z.literal('/users/{id}') }),
    response: z.object({ code: z.literal(200), body: z.object({ id: z.number(), name: z.string() }) }),
  },
};

const checkedClient = new Client('checked', {
  protocol: new HttpProtocol({ schema: userApiSchema }),
  targetAddress: { host: 'localhost', port: 3000 },
});

const checked = testCase('typed by a schema', (test) => {
  const api = test.use(checkedClient);

  api.request('getUser', { method: 'GET', path: '/users/1' });
  api.onResponse('getUser').assert((res) => res.body.name === 'Alice');
});
```

A path with `{param}` works as in a service type: the client writes a path that fits, and a server hook gets the values in `params`.

See [Schema Validation](/guide/schema-validation). The [CLI](/guide/cli) generates schemas from OpenAPI documents and `.proto` files.

## Loose Mode

Without a type every name is accepted, and payloads are `unknown`:

```typescript
const probe = new Client('probe', {
  protocol: new HttpProtocol(),
  targetAddress: { host: 'localhost', port: 3000 },
});

const anything = testCase('probe', (test) => {
  const api = test.use(probe);

  api.request('anything', { method: 'GET', path: '/whatever' });
  api.onResponse('anything').assert((res) => res.code === 200);
});
```

## Requests as a Function

The result of a function has the same types as a value:

```typescript
api.request('createUser', () => ({ method: 'POST', path: '/users', body: { name: dynamicName } }));
```

A handler that returns a changed message keeps its type with the spread operator:

```typescript
mock.onRequest('deleteUser', { method: 'DELETE', path: '/users/{id}' }).transform((req) => ({
  ...req,
  headers: { ...req.headers, 'x-trace-id': traceId },
}));
```
