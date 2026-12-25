# Type Safety

A protocol gets a description of your service as a TypeScript type or as a schema. Every step builder from `test.use(component)` is then typed: operations, requests, responses, messages, path parameters and topics.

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

  pub.publish('order-created', { orderId: 'ORD-1', total: 99.99 });
  // @ts-expect-error trackingNumber is missing
  pub.publish('order-shipped', { orderId: 'ORD-1' });

  test.use(subscriber).waitMessage('order-created').assert((message) => message.payload.total > 0);
});
```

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

TypeScript widens `'GET'` to `string` in the result of a function. Keep the literal with `as const`:

```typescript
api.request('createUser', () => ({
  method: 'POST' as const,
  path: '/users' as const,
  body: { name: dynamicName },
}));
```

A handler that returns a changed message keeps its type with the spread operator:

```typescript
mock.onRequest('deleteUser', { method: 'DELETE', path: '/users/{id}' }).transform((req) => ({
  ...req,
  headers: { ...req.headers, 'x-trace-id': traceId },
}));
```
