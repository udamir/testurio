# @testurio/adapter-rabbitmq

RabbitMQ adapter for [Testurio](https://github.com/udamir/testurio) Publisher/Subscriber components.

## Installation

```bash
npm install @testurio/adapter-rabbitmq
```

## Usage

```typescript
import { TestScenario, testCase, Publisher, Subscriber } from 'testurio';
import { RabbitMQAdapter } from '@testurio/adapter-rabbitmq';

const adapter = new RabbitMQAdapter({
  url: 'amqp://localhost:5672',
  exchange: 'events',
  exchangeType: 'topic',
});

interface Topics {
  'orders.created': { orderId: string };
  'orders.#': { orderId: string };
}

const publisher = new Publisher<Topics>('pub', { adapter });
const subscriber = new Subscriber<Topics>('sub', { adapter });

const scenario = new TestScenario({
  name: 'RabbitMQ Messaging Test',
  components: [subscriber, publisher],
});

const tc = testCase('should publish and receive message', (test) => {
  const pub = test.use(publisher);
  const sub = test.use(subscriber);

  // The topic is the routing key
  pub.publish('orders.created', { orderId: '123' });

  // Topics are subscribed before the first step runs
  sub
    .waitMessage('orders.#')
    .timeout(5000)
    .assert('order 123 is announced', (message) => message.payload.orderId === '123');
});

const result = await scenario.run(tc);
```

## Configuration

```typescript
const configured = new RabbitMQAdapter({
  // Required
  url: 'amqp://user:password@localhost:5672/vhost',

  // Optional
  exchange: 'events',     // Without it messages go straight to queues
  exchangeType: 'topic',  // 'direct' | 'fanout' | 'topic' | 'headers', only with an exchange
  durable: true,          // Exchange survives broker restarts
  prefetch: 1,            // Consumer prefetch count
  autoAck: true,          // The broker forgets a message as soon as it is sent
  heartbeat: 30,          // Seconds; default: what the broker suggests
  queueOptions: {},       // Options of the queues that are created
  socketOptions: { timeout: 5000 }, // Limit for connecting in milliseconds
});
```

With `autoAck: false` a message is acknowledged after its `onMessage` hooks have run, and rejected without requeue when one of them fails. A message for a `waitMessage` step is acknowledged when it arrives.

## Without an Exchange

Without `exchange` a topic is the name of a queue. The queue is created when it does not exist; an existing one is used as it is.

```typescript
const queues = new RabbitMQAdapter({ url: 'amqp://localhost:5672' });

const jobPublisher = new Publisher('job-pub', { adapter: queues });
const jobSubscriber = new Subscriber('job-sub', { adapter: queues });

const job = testCase('a job is queued', (test) => {
  test.use(jobPublisher).publish('order-jobs', { orderId: '123' });
  test.use(jobSubscriber).waitMessage('order-jobs');
});
```

A queue gives each message to one consumer only. Patterns and queues that already have a consumer are therefore refused; use an exchange for them.

## Publish Options

```typescript
const withOptions = testCase('publish with options', (test) => {
  test.use(publisher).publish('orders.created', { orderId: '123' }, {
    routingKey: 'eu.orders.created', // Default: the topic
    key: 'order-123',                // message.key of the subscriber, does not change the routing
    headers: { source: 'test' },
  });
});
```

## Topic Patterns

RabbitMQ topic exchange supports pattern matching:

- `*` matches exactly one word (e.g., `orders.*` matches `orders.created`)
- `#` matches zero or more words (e.g., `orders.#` matches `orders.created.eu`)

## Message Metadata

Access RabbitMQ-specific metadata from received messages:

```typescript
import { getRoutingKey, isRedelivered } from '@testurio/adapter-rabbitmq';

const metadata = testCase('reads the metadata', (test) => {
  test
    .use(subscriber)
    .waitMessage('orders.#')
    .assert('routing key', (message) => getRoutingKey(message.metadata) === 'orders.created')
    .assert('is new', (message) => !isRedelivered(message.metadata));
});
```

## License

MIT
