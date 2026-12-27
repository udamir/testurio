# Schema Validation

A schema gives a protocol its types and checks the messages while the test runs.

<!-- snippet
import { AsyncClient, Client, HttpProtocol, Publisher, Server, Subscriber, ValidationError, testCase } from 'testurio';
import { KafkaAdapter } from '@testurio/adapter-kafka';
-->

## Protocols with a Schema

```typescript
import { z } from 'zod';
import { Client, HttpProtocol, Server } from 'testurio';

const userApiSchema = {
  getUsers: {
    request: z.object({ method: z.literal('GET'), path: z.literal('/users') }),
    response: z.object({
      code: z.literal(200),
      body: z.array(z.object({ id: z.number(), name: z.string() })),
    }),
  },
};

// The types come from the schema
const client = new Client('api', {
  protocol: new HttpProtocol({ schema: userApiSchema }),
  targetAddress: { host: 'localhost', port: 3000 },
});
```

A path with parameters is a template, `path: z.literal('/users/{id}')`. Every path that fits it is valid, such as `/users/1`.

The other protocols work in the same way. Protocols with connections have `clientMessages` and `serverMessages`:

```typescript
import { WebSocketProtocol } from '@testurio/protocol-ws';

const chatSchema = {
  clientMessages: {
    ping: z.object({ seq: z.number() }),
  },
  serverMessages: {
    pong: z.object({ seq: z.number(), timestamp: z.number() }),
  },
};

const wsClient = new AsyncClient('ws', {
  protocol: new WebSocketProtocol({ schema: chatSchema }),
  targetAddress: { host: 'localhost', port: 4000 },
});
```

## Automatic Validation

With a schema every message is checked where it is sent and where it arrives. A message that does not fit fails the test case with `ERR_VALIDATION`. The check does not change the message: it is sent and handled as it is, without defaults or conversions of the schema. The types are those of the result of the schema, so they are wrong for a field with `default()` or `z.coerce`: avoid both here.

| Component | Checks | Switch |
|---|---|---|
| `Client` | the requests it sends | `validateRequests` |
| `Client` | the responses it gets | `validateResponses` |
| `Server` | the requests it gets | `validateRequests` |
| `Server` | the answers of its mocks | `validateResponses` |
| `AsyncClient`, `AsyncServer` | the messages of the client | `validateMessages` |
| `AsyncClient`, `AsyncServer` | the events of the server | `validateEvents` |
| `Publisher`, `Subscriber` | the payloads | `validateMessages` |

All switches are on by default. Turn one off to send a wrong message on purpose:

```typescript
const wrongRequests = new Client('wrong', {
  protocol: new HttpProtocol({ schema: userApiSchema }),
  targetAddress: { host: 'localhost', port: 3000 },
  validation: { validateRequests: false },
});
```

## Validation in a Step

`.validate()` checks the message in a chain of handlers. It is meant for components without a schema, or for a stricter one:

```typescript
const looseClient = new Client('loose', {
  protocol: new HttpProtocol(),
  targetAddress: { host: 'localhost', port: 3000 },
});

const UsersResponse = z.object({
  code: z.literal(200),
  body: z.array(z.object({ id: z.number(), name: z.string().min(1) })),
});

const tc = testCase('validate the response', (test) => {
  const api = test.use(looseClient);

  api.request('getUsers', { method: 'GET', path: '/users' });
  api
    .onResponse('getUsers')
    .validate(UsersResponse)
    // From here on the response has the type of the schema
    .assert('first is Alice', (res) => res.body[0].name === 'Alice');
});
```

The schema is one for the **whole message**: `{ code, body, headers }` for HTTP, `{ topic, payload, ... }` for a `Subscriber`. In contrast to the automatic validation, the next handlers get the result of the schema, with its defaults and conversions.

`.validate()` without an argument uses the schema of the component, for a `Subscriber` the one of the topic for the payload. Without one it throws `ERR_NO_SCHEMA`.

## Errors

A `ValidationError` has the code `ERR_VALIDATION` and the fields `componentName`, `operationId` and `direction`. The error of the schema is in `cause`. The text names the component, the message and each wrong field:

```typescript
const showCause = (error: unknown) => {
  if (error instanceof ValidationError) console.log(error.componentName, error.operationId, error.cause);
};
```

## Other Schema Libraries

A schema is any object with a synchronous `parse()` that returns the value or throws:

```typescript
interface SchemaLike<T> {
  parse(data: unknown): T;
}
```

## Message Queues

A `Publisher` and a `Subscriber` have the schema themselves. It describes the payload of each topic:

```typescript
const orderSchema = {
  'order-created': z.object({ orderId: z.string(), amount: z.number() }),
  'order-shipped': z.object({ orderId: z.string(), trackingNumber: z.string() }),
};

const kafka = new KafkaAdapter({ brokers: ['localhost:9092'] });

const publisher = new Publisher('pub', { adapter: kafka, schema: orderSchema });
const subscriber = new Subscriber('sub', { adapter: kafka, schema: orderSchema });
```

For tombstones of Kafka the schema has to accept `null`: `z.object({ orderId: z.string() }).nullable()`.

### Patterns

A schema can also belong to a [pattern](/guide/components#patterns), for example `'orders.*'`. For a received message:

1. The schema of its real topic decides, also when the message came for a pattern.
2. Without one the schemas of the subscribed patterns that fit are used. The message is valid when one of them accepts it.
3. Without any schema there is no check. The same holds for a fanout or headers exchange of RabbitMQ when the routing key has no schema.

`.validate()` without an argument also starts with the schema of the real topic. Without one it takes the schema of its own hook.

## Typing Modes

| Mode | Usage | Runtime Validation |
|------|-------|--------------------|
| **Schema-first** | `new HttpProtocol({ schema: zodSchema })` | Yes |
| **Service type** | `new HttpProtocol<ServiceDef>()` | No |
| **Loose** | `new HttpProtocol()` | No — any name accepted |

## Generated Schemas

`@testurio/cli` generates schemas from OpenAPI documents and `.proto` files:

```bash
testurio generate openapi.yaml
```

```typescript
import { operations } from './petstore.schema';

const protocol = new HttpProtocol({ schema: operations });
```

See the [CLI Guide](/guide/cli) for more details.
