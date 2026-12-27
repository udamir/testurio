# Message Queue Examples

| Queue | Package |
|---|---|
| Kafka | [`@testurio/adapter-kafka`](/api/adapter-kafka) |
| RabbitMQ | [`@testurio/adapter-rabbitmq`](/api/adapter-rabbitmq) |
| Redis Pub/Sub | [`@testurio/adapter-redis`](/api/adapter-redis) |

The steps are the same for all of them. Only the adapter differs.

## Kafka

```typescript
import { Publisher, Subscriber, TestScenario, testCase } from 'testurio';
import { KafkaAdapter } from '@testurio/adapter-kafka';

interface OrderTopics {
  'order-created': { orderId: string; customerId: string; total: number };
  'order-shipped': { orderId: string; trackingNumber: string };
}

const kafka = new KafkaAdapter({ brokers: ['localhost:9092'] });

const pub = new Publisher<OrderTopics>('order-pub', { adapter: kafka });
const sub = new Subscriber<OrderTopics>('order-sub', { adapter: kafka });

const scenario = new TestScenario({
  name: 'Order Events',
  components: [sub, pub],
});
```

## RabbitMQ

```typescript
import { RabbitMQAdapter } from '@testurio/adapter-rabbitmq';

const rabbit = new RabbitMQAdapter({
  url: 'amqp://localhost:5672',
  exchange: 'orders',
  exchangeType: 'topic',
});

const rabbitPub = new Publisher<OrderTopics>('rabbit-pub', { adapter: rabbit });
const rabbitSub = new Subscriber<OrderTopics>('rabbit-sub', { adapter: rabbit });
```

## Redis Pub/Sub

```typescript
import { RedisPubSubAdapter } from '@testurio/adapter-redis';

const redis = new RedisPubSubAdapter({ host: 'localhost', port: 6379 });

const redisPub = new Publisher<OrderTopics>('redis-pub', { adapter: redis });
const redisSub = new Subscriber<OrderTopics>('redis-sub', { adapter: redis });
```

## Publish and Receive

```typescript
const created = testCase('order is created', (test) => {
  test.use(pub).publish('order-created', { orderId: 'ORD-1', customerId: 'C-1', total: 99.99 });

  test
    .use(sub)
    .waitMessage('order-created')
    .assert('order id', (message) => message.payload.orderId === 'ORD-1')
    .assert('total', (message) => message.payload.total === 99.99);
});
```

The subscription is ready before the first step, so no message is lost.

## Several Topics

```typescript
const shipped = testCase('order is created, then shipped', (test) => {
  const publisher = test.use(pub);
  const subscriber = test.use(sub);

  publisher.publish('order-created', { orderId: 'ORD-2', customerId: 'C-2', total: 150 });
  subscriber.waitMessage('order-created').assert((message) => message.payload.orderId === 'ORD-2');

  publisher.publish('order-shipped', { orderId: 'ORD-2', trackingNumber: 'T-789' });
  subscriber.waitMessage('order-shipped').assert((message) => message.payload.trackingNumber === 'T-789');
});
```

`waitMessageFrom(['order-created', 'order-shipped'])` accepts a message of any of the topics.

## One of Many Messages

```typescript
const highValue = testCase('finds the large order', (test) => {
  const publisher = test.use(pub);
  const subscriber = test.use(sub);

  publisher.publishBatch('order-created', [
    { payload: { orderId: 'ORD-3', customerId: 'C-3', total: 10 } },
    { payload: { orderId: 'ORD-4', customerId: 'C-4', total: 200 } },
  ]);

  subscriber
    .waitMessage('order-created', { matcher: (message) => message.payload.total > 100 })
    .assert((message) => message.payload.orderId === 'ORD-4');
});
```

## An API That Publishes

```typescript
import { Client, HttpProtocol } from 'testurio';

interface OrderApi {
  placeOrder: {
    request: { method: 'POST'; path: '/orders'; body: { customerId: string; total: number } };
    response: { code: 201; body: { orderId: string } } | { code: 400; body: { error: string } };
  };
  getUser: {
    request: { method: 'GET'; path: '/users/{id}' };
    response: { code: 200; body: { name: string } } | { code: 404 };
  };
}

const orderApi = new Client('order-api', {
  protocol: new HttpProtocol<OrderApi>(),
  targetAddress: { host: 'localhost', port: 3000 },
});

let orderId = '';

const placeOrder = testCase('placing an order publishes an event', (test) => {
  const api = test.use(orderApi);

  api.request('placeOrder', { method: 'POST', path: '/orders', body: { customerId: 'C-5', total: 20 } });
  api.onResponse('placeOrder').assert((res) => {
    if (res.code !== 201) return false;
    orderId = res.body.orderId;
    return true;
  });

  test
    .use(sub)
    .waitMessage('order-created', { matcher: (message) => message.payload.customerId === 'C-5' })
    .timeout(10_000)
    .assert('has the id of the response', (message) => message.payload.orderId === orderId);
});
```

- The matcher takes only the message of this customer. Other tests and programs may publish to the same topic at the same time.
- A matcher runs when the message arrives, and that can be before the response. So it compares with a value that the test knows from the start. The `assert()` of a wait step runs later, with the step.

## Subscribing in a Step

```typescript
const manual = new Subscriber<OrderTopics>('manual-sub', { adapter: kafka, autoSubscribe: false });

const inSteps = testCase('subscribe later', (test) => {
  const subscriber = test.use(manual);

  subscriber.subscribe(['order-created', 'order-shipped']);
  test.use(pub).publish('order-shipped', { orderId: 'ORD-6', trackingNumber: 'T-1' });
  subscriber.waitMessage('order-shipped');
  subscriber.unsubscribe();
});
```

Without topics, `subscribe()` takes those of all hooks of the test case, and `unsubscribe()` ends all subscriptions.

## Schema Validation

```typescript
import { z } from 'zod';

const validated = new Publisher('validated-pub', {
  adapter: kafka,
  schema: {
    'order-created': z.object({ orderId: z.string(), total: z.number().positive() }),
  },
});
```

A message that does not match is not published, and its step fails.

## Protocol Buffers and Other Formats

Pass a `codec`. See [Custom Codec Examples](/examples/custom-codecs#protocol-buffers-over-kafka).

## Nothing Was Published

A test cannot wait for nothing. Let the system publish something else afterwards, and check that this is the first message:

```typescript
const refused = testCase('a refused order is not announced', (test) => {
  const api = test.use(orderApi);

  api.request('placeOrder', { method: 'POST', path: '/orders', body: { customerId: 'C-6', total: -1 } });
  api.onResponse('placeOrder').assert('is refused', (res) => res.code === 400);
  api.request('placeOrder', { method: 'POST', path: '/orders', body: { customerId: 'C-6', total: 20 } });
  api.onResponse('placeOrder').assert('is accepted', (res) => res.code === 201);

  test
    .use(sub)
    .waitMessage('order-created', { matcher: (message) => message.payload.customerId === 'C-6' })
    .assert('only the accepted order is announced', (message) => message.payload.total === 20);
});
```

Both messages have to arrive in the order in which they were sent. On Kafka this needs one partition, for example by the same key. On RabbitMQ and Redis the system has to send both over one connection, on RabbitMQ also over one channel.

## Exactly One Message

Wait steps take the messages in the order of their arrival. A message that comes twice takes the place of the next one:

```typescript
const once = testCase('an order is announced once', (test) => {
  const api = test.use(orderApi);
  const subscriber = test.use(sub);

  for (const total of [10, 20]) {
    api.request('placeOrder', { method: 'POST', path: '/orders', body: { customerId: 'C-7', total } });
    api.onResponse('placeOrder').assert('is accepted', (res) => res.code === 201);
  }

  subscriber
    .waitMessage('order-created', { matcher: (message) => message.payload.customerId === 'C-7' })
    .assert('the first order', (message) => message.payload.total === 10);
  subscriber
    .waitMessage('order-created', { matcher: (message) => message.payload.customerId === 'C-7' })
    .assert('then the second', (message) => message.payload.total === 20);
});
```

For exactly three messages write three wait steps, and one for the message that follows. The rule about the order is the same as above.

A message that comes again after its wait step has got one gives the test case the warning `WARN_UNEXPECTED_MESSAGE`:

```text
Subscriber "events": 1 unexpected message "order-created".
  Nearest hook: waitMessage("order-created"), which has its message already
```

- It counts for the same topic or pattern, and only when the `matcher` accepts the message. A message that an `onMessage()` hook or another wait step takes gives no warning.
- Only messages that arrive until the last step has ended are seen. To see a later one, let the test wait for something that the system publishes after it, as above.
- Test cases that run at the same time get the messages of each other: give their wait steps matchers.
- [`failOnWarnings`](/guide/errors-and-warnings#fail-on-warnings) makes the warning a failure.

## Dead Letters

RabbitMQ moves a message that a program refuses to its dead letter queue. Read this queue with an adapter without an exchange:

```typescript
interface DeadOrders {
  'orders.dead': { orderId: string };
}

const queues = new RabbitMQAdapter({ url: 'amqp://localhost:5672' });
const deadLetters = new Subscriber<DeadOrders>('dead-letters', { adapter: queues });

const deadLetter = testCase('an order that nobody can handle is a dead letter', (test) => {
  test.use(rabbitPub).publish('order-created', { orderId: 'ORD-7', customerId: 'C-8', total: -1 });

  test
    .use(deadLetters)
    .waitMessage('orders.dead', { matcher: (message) => message.payload.orderId === 'ORD-7' })
    .assert('was refused once', (message) => {
      const [death] = message.metadata.properties.headers['x-death'] ?? [];
      return death?.count === 1 && death.reason === 'rejected';
    });
});
```

## Request and Reply

RabbitMQ carries a request and its answer in two messages. `replyTo` names the queue for the answer, `correlationId` the request.

The test asks, the system answers:

```typescript
interface PriceQueues {
  'price.requests': { orderId: string };
  'price.answers': { price: number };
}

const pricePub = new Publisher<PriceQueues>('price-pub', { adapter: queues });
const priceSub = new Subscriber<PriceQueues>('price-sub', { adapter: queues });

const asksForPrice = testCase('the system answers a price request', (test) => {
  test
    .use(pricePub)
    .publish('price.requests', { orderId: 'ORD-8' }, { replyTo: 'price.answers', correlationId: 'ask-8' });

  test
    .use(priceSub)
    .waitMessage('price.answers', { matcher: (message) => message.metadata.properties.correlationId === 'ask-8' })
    .assert('has a price', (message) => message.payload.price > 0);
});
```

The system asks, the test answers. The options are a function, because the test knows them only after the request has arrived:

```typescript
const answersPrice = testCase('the system uses the price of the answer', (test) => {
  const api = test.use(orderApi);
  let request = { replyTo: '', correlationId: '' };

  // The system asks for the price before it answers this request
  api.request('placeOrder', { method: 'POST', path: '/orders', body: { customerId: 'C-9', total: 10 } });

  test
    .use(priceSub)
    .waitMessage('price.requests')
    .assert('asks for an answer', ({ metadata: { properties } }) => {
      request = { replyTo: properties.replyTo ?? '', correlationId: properties.correlationId ?? '' };
      return request.replyTo !== '';
    });
  test.use(pricePub).publish('price.answers', { price: 10 }, () => ({
    routingKey: request.replyTo,
    correlationId: request.correlationId,
  }));

  api.onResponse('placeOrder').assert('is accepted', (res) => res.code === 201);
});
```

Without an exchange `routingKey` is the name of the queue. The topic, here `price.answers`, only gives the type of the payload.

## Deleted Records on Kafka

The payload `null` is a tombstone: it tells that the record with this key is deleted. The type of the topic has to allow it:

```typescript
interface UserTopics {
  users: { name: string } | null;
}

const userPub = new Publisher<UserTopics>('user-pub', { adapter: kafka });

const deletedUser = testCase('the system forgets a deleted user', (test) => {
  const api = test.use(orderApi);

  test.use(userPub).publish('users', { name: 'Alice' }, { key: '7' });
  api.request('getUser', { method: 'GET', path: '/users/7' }).retry((res) => res.code !== 200);
  api.onResponse('getUser').assert('knows the user', (res) => res.code === 200);

  test.use(userPub).publish('users', null, { key: '7' });
  api.request('getUser', { method: 'GET', path: '/users/7' }).retry((res) => res.code !== 404);
  api.onResponse('getUser').assert('has forgotten the user', (res) => res.code === 404);
});
```

A tombstone of the system arrives with `message.payload === null`.

## Broken Messages

A codec that sends the text as it is lets the test publish something that is no JSON:

```typescript
import type { Codec } from 'testurio';

const textCodec: Codec<string> = {
  name: 'text',
  wireFormat: 'text',
  encode: (data) => String(data),
  decode: (wire) => String(wire),
};

const brokenPub = new Publisher<{ 'order-created': string }>('broken-pub', { adapter: kafka, codec: textCodec });

const brokenMessage = testCase('the system goes on after a broken message', (test) => {
  test.use(brokenPub).publish('order-created', '{"orderId":', { key: 'C-10' });
  test.use(pub).publish('order-created', { orderId: 'ORD-10', customerId: 'C-10', total: 5 }, { key: 'C-10' });

  test.use(sub).waitMessage('order-shipped', { matcher: (message) => message.payload.orderId === 'ORD-10' });
});
```

The key puts both messages into one partition, so the system reads the broken one first.

## The System Has Read Everything

A `DataSource` with the admin client of `kafkajs` compares the position of a consumer group with the end of the topic:

```typescript
import { type Admin, Kafka } from 'kafkajs';
import { DataSource, type DataSourceAdapter } from 'testurio';

class KafkaAdminAdapter implements DataSourceAdapter<Admin, { brokers: string[] }> {
  readonly type = 'kafka-admin';
  private readonly admin: Admin;
  private connected = false;

  constructor(readonly config: { brokers: string[] }) {
    this.admin = new Kafka(config).admin();
  }

  async init() {
    await this.admin.connect();
    this.connected = true;
  }

  async dispose() {
    this.connected = false;
    await this.admin.disconnect();
  }

  getClient() {
    return this.admin;
  }

  isConnected() {
    return this.connected;
  }

  on() {
    return () => {};
  }
}

/** Messages of the topic that the group has not read yet */
async function unread(admin: Admin, groupId: string, topic: string): Promise<number> {
  const ends = await admin.fetchTopicOffsets(topic);
  const [{ partitions }] = await admin.fetchOffsets({ groupId, topics: [topic] });
  const read = new Map(partitions.map(({ partition, offset }) => [partition, Math.max(Number(offset), 0)]));
  return ends.reduce((sum, { partition, high }) => sum + Number(high) - (read.get(partition) ?? 0), 0);
}

const broker = new DataSource('broker', { adapter: new KafkaAdminAdapter({ brokers: ['localhost:9092'] }) });

const readAll = testCase('the system reads all orders', (test) => {
  test.use(pub).publishBatch('order-created', [
    { payload: { orderId: 'ORD-11', customerId: 'C-11', total: 1 } },
    { payload: { orderId: 'ORD-12', customerId: 'C-11', total: 2 } },
  ]);

  test
    .use(broker)
    .exec('unread orders of the shop', (admin) => unread(admin, 'shop', 'order-created'))
    .retry((count) => count > 0)
    .assert('nothing is left', (count) => count === 0);
});
```

The group counts a message as read when the system has committed it.

## Avro with a Schema Registry

[`@kafkajs/confluent-schema-registry`](https://www.npmjs.com/package/@kafkajs/confluent-schema-registry) reads and writes the format of the registry. A codec connects it with the components:

```typescript
import { SchemaRegistry } from '@kafkajs/confluent-schema-registry';

const registry = new SchemaRegistry({ host: 'http://localhost:8081' });

const avroCodec: Codec<Uint8Array> = {
  name: 'avro',
  wireFormat: 'binary',
  encode: async (data, topic) => registry.encode(await registry.getLatestSchemaId(`${topic}-value`), data),
  decode: (wire) => registry.decode(Buffer.from(wire)),
};

interface PaymentTopics {
  payments: { orderId: string; amount: number };
  receipts: { orderId: string; amount: number };
}

const paymentPub = new Publisher<PaymentTopics>('payment-pub', { adapter: kafka, codec: avroCodec });
const receiptSub = new Subscriber<PaymentTopics>('receipt-sub', { adapter: kafka, codec: avroCodec });

const payment = testCase('a payment has a receipt', (test) => {
  test.use(paymentPub).publish('payments', { orderId: 'ORD-13', amount: 30 });

  test
    .use(receiptSub)
    .waitMessage('receipts', { matcher: (message) => message.payload.orderId === 'ORD-13' })
    .assert('with the same amount', (message) => message.payload.amount === 30);
});
```

## Redis Streams

`Publisher` and `Subscriber` use Redis Pub/Sub. Read and write streams with a `DataSource`:

```typescript
import { RedisAdapter } from '@testurio/adapter-redis';

const store = new DataSource('store', { adapter: new RedisAdapter({ host: 'localhost', port: 6379 }) });

const streamed = testCase('an order is in the stream once', (test) => {
  test.use(orderApi).request('placeOrder', {
    method: 'POST',
    path: '/orders',
    body: { customerId: 'C-14', total: 40 },
  });
  test.use(orderApi).onResponse('placeOrder').assert('is accepted', (res) => res.code === 201);

  test
    .use(store)
    .exec('entries of customer C-14', async (client) => {
      const entries = await client.xrange('orders-stream', '-', '+');
      return entries.filter(([, fields]) => fields.includes('C-14'));
    })
    .retry((entries) => entries.length === 0)
    .assert('there is one', (entries) => entries.length === 1);
});
```
