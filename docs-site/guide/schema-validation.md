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

With a schema every message is checked where it is sent and where it arrives. A message that does not fit fails the test case with `ERR_VALIDATION`. The check does not change the message: it is sent and handled as it is, without defaults or conversions of the schema. A function in the schema must not write into the message, because this check does not copy it.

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

`timeout` of a request is an option and not sent, so a schema does not see it, also a `z.strictObject()`. It does when it names a field `timeout`, or when it is an object of your own with `parse()`.

## Types of the Messages

A message has the type that its schema **accepts**. This is what you send, and what arrives:

| In the schema | Type of the message |
|---|---|
| `z.string().default('USD')` | `string \| undefined`, the field may be missing |
| `z.string().transform((text) => text.length)` | `string` |
| `z.coerce.date()`, `z.preprocess(…)` | `unknown`, because zod accepts every value |
| `z.coerce.date<string>()` | `string` |
| `z.string().brand<'UserId'>()` | `string` to send. In a message that arrives it has the brand, because the schema has checked it |
| `const UserSchema: z.ZodType<User> = …` | `User`, for the whole message and for a field of its `z.object()`, such as `body: UserSchema`. Deeper, such as in `z.array(UserSchema)`, it is `unknown`: write `z.ZodType<User, User>`, or no type |
| An object of your own with `parse()` | The type of its result |

So a field with a default can be left out, and a test sees whether the server has sent it:

```typescript
const accountSchema = {
  getAccount: {
    request: z.object({ method: z.literal('GET'), path: z.literal('/accounts/{id}') }),
    response: z.object({
      code: z.literal(200),
      body: z.object({ id: z.number(), currency: z.string().default('USD') }),
    }),
  },
};

const accounts = new Client('accounts', {
  protocol: new HttpProtocol({ schema: accountSchema }),
  targetAddress: { host: 'localhost', port: 3000 },
});

const inDollars = testCase('the account is in dollars', (test) => {
  const api = test.use(accounts);

  api.request('getAccount', { method: 'GET', path: '/accounts/1' });
  // Fails when the server leaves the field out
  api.onResponse('getAccount').assert((res) => res.body.currency === 'USD');
});
```

| Check of the field | When the server leaves it out |
|---|---|
| `res.body.currency === 'USD'` | fails |
| `res.body.currency.length === 3` | does not compile, the field may be missing |
| `res.body.currency?.length === 3` | fails |
| `.transform((res) => accountSchema.getAccount.response.parse(res))` first | passes, the schema fills it in |

In a [query](/guide/type-safety#query-in-a-hook) a `Server` turns the text into a number or a boolean when the schema says so. This is the only conversion: defaults are not filled in, and no other value is changed.

A brand counts for a text, a number or another single value, also in objects, lists, tuples, `.and()`, and in optional and nullable fields or fields with a default. The brand of a whole object or list, such as `z.object({ … }).brand<'User'>()`, is not in the type of a message. A function that takes such a message has a parameter of the type `z.input<typeof User>`. For the brand itself use `.transform((m) => Schema.parse(m))`.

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
    // From here on the response has the type that the schema accepts
    .assert('first is Alice', (res) => res.body[0].name === 'Alice');
});
```

The schema is one for the **whole message**: `{ code, body, headers }` for HTTP, `{ topic, payload, ... }` for a `Subscriber`.

`.validate()` without an argument uses the schema of the component, for a `Subscriber` the one of the topic for the payload. Without one it throws `ERR_NO_SCHEMA`.

### The Message Stays

`.validate()` only checks. The next handler gets the message as it came, and a proxy sends on every field, also one that the schema does not name. Defaults, `z.coerce` and `transform()` of a schema run as a part of the check, but their result is not used.

To work with the converted values, parse the message in `.transform()`:

```typescript
const Invoice = z.object({
  code: z.literal(200),
  body: z.object({ day: z.coerce.date(), currency: z.string().default('USD') }),
});

const invoices = testCase('an invoice of this century', (test) => {
  const api = test.use(looseClient);

  api.request('getInvoice', { method: 'GET', path: '/invoices/1' });
  api
    .onResponse('getInvoice')
    .transform((res) => Invoice.parse(res))
    .assert((res) => res.body.day.getFullYear() >= 2000 && res.body.currency.length === 3);
});
```

| Where | How to convert |
|---|---|
| `Client`, `AsyncClient` | `.transform((m) => Schema.parse(m))` |
| Payload of a queue message | `.transform((m) => ({ ...m, payload: Order.parse(m.payload) }))` |
| Mock | `.mockResponse((req) => { const body = Body.parse(req.body); … })` |
| Proxy, for the backend | `.proxy((m) => ({ ...m, body: Body.parse(m.body) }))` |

### The Type after `.validate(schema)`

It is what the schema **accepts**, and nothing of the service: a field with `default()` may be `undefined`, one with `z.coerce` is `unknown`, one with `brand()` has the brand, and a field that the schema does not name is a compile error. `.validate()` without an argument keeps the type.

A schema with the type `z.ZodType<User>` gives `User`, also as a field of the `z.object()` of a message. Deeper it is `unknown`, because zod does not say what it accepts. Write `z.ZodType<User, User>`, or no type.

### A Proxy

What a proxy sends on is a whole message of the service. So after a schema for a part of the message, `proxy(fn)` and `transform(fn)` are compile errors. The same is true for a schema that allows more than the service, such as `z.string()` for a status with two values. When nothing changes, leave the function out: `.proxy()`. Otherwise use two hooks, one that checks and one that changes:

```typescript
interface OrderApi {
  order: {
    request: { method: 'POST'; path: '/orders'; body: { id: string; status: 'new' | 'paid' } };
    response: { code: 201 };
  };
}
const proxy = new Server('proxy', {
  protocol: new HttpProtocol<OrderApi>(),
  listenAddress: { host: 'localhost', port: 3000 },
  targetAddress: { host: 'localhost', port: 4000 },
});
const NewOrder = z.object({ body: z.object({ status: z.literal('new') }) });

const paid = testCase('every order is paid', (test) => {
  const orders = test.use(proxy);
  const route = { method: 'POST', path: '/orders' } as const;

  orders.onRequest('order', route).validate(NewOrder);
  orders.onRequest('order', route).proxy((req) => ({ ...req, body: { ...req.body, status: 'paid' } }));
});
```

When the check fails, the test case fails, but the backend still gets the changed message.

### Schemas with Own Functions

A function in a schema gets a copy of the message, so it cannot change the message by writing into it. Some values cannot be copied, and the function gets the value itself: `Buffer`, objects of a class, `FormData`, `URLSearchParams`, streams and functions. A `Map` or `Set` with such a value in it is not copied either. A comparison with `===` between an object of the message and one of the test is false, because it sees the copy.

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

For `.validate(schema)` it should also say what it accepts. zod does that. A check of your own says it with `asserts`:

```typescript
interface User {
  id: number;
}

const UserCheck = {
  parse(data: unknown): asserts data is User {
    if (typeof Object(data).id !== 'number') throw new Error('not a user: it needs an id');
  },
};
```

Schemas of valibot and ArkType say it in `~standard` and need a `parse()`:

<!-- snippet
import { z as v } from 'zod';
-->

```typescript
const UserSchema = v.object({ id: v.number() });
const User = { '~standard': UserSchema['~standard'], parse: (data: unknown) => v.parse(UserSchema, data) };
```

After any other object with `parse()` the message keeps the type that it had before.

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
