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
    response: { code: 201; body: { orderId: string } };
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
    orderId = res.body.orderId;
    return res.code === 201;
  });

  test.use(sub).onMessage('order-created').assert((message) => message.payload.customerId === 'C-5');
  test
    .use(sub)
    .waitMessage('order-created', { matcher: (message) => message.payload.orderId === orderId })
    .timeout(10_000);
});
```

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
