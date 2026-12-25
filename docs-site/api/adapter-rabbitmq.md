# @testurio/adapter-rabbitmq

RabbitMQ for `Publisher` and `Subscriber`.

```bash
npm install @testurio/adapter-rabbitmq --save-dev
```

## RabbitMQAdapter

```typescript
import { Publisher, Subscriber, TestScenario, testCase } from 'testurio';
import { RabbitMQAdapter } from '@testurio/adapter-rabbitmq';

interface OrderTopics {
  'orders.created': { orderId: string };
  'orders.*': { orderId: string };
}

const rabbit = new RabbitMQAdapter({ url: 'amqp://localhost:5672', exchange: 'events' });

const publisher = new Publisher<OrderTopics>('pub', { adapter: rabbit });
const subscriber = new Subscriber<OrderTopics>('sub', { adapter: rabbit });

const scenario = new TestScenario({ name: 'Orders', components: [publisher, subscriber] });

const tc = testCase('order is published', (test) => {
  test.use(publisher).publish('orders.created', { orderId: 'ORD-1' });
  test.use(subscriber).waitMessage('orders.*').assert((message) => message.payload.orderId === 'ORD-1');
});
```

| Option | Default | Description |
|---|---|---|
| `url` | required | For example `amqp://user:password@localhost:5672/vhost` |
| `exchange` | — | Exchange for all messages. [Without it](#without-an-exchange) topics are queues |
| `exchangeType` | `"topic"` | `topic`, `direct`, `fanout` or `headers`. Only with an exchange |
| `durable` | `true` | The exchange survives a restart of the broker |
| `prefetch` | `1` | Messages that a consumer gets before it has acknowledged the earlier ones |
| `autoAck` | `true` | The broker forgets a message as soon as it is sent |
| `queueOptions` | — | Options of the queues that are created |
| `heartbeat` | what the broker suggests | In seconds, `0` for none |
| `socketOptions` | `{ timeout: 5000 }` | Options of the connection, with the limit for connecting in ms |

A wrong or unknown option throws `ERR_INVALID_OPTION`.

With `autoAck: false` a message is acknowledged after its `onMessage()` hooks have run, and rejected without requeue when one of them fails. A message for a wait step is acknowledged when it arrives.

## Topics

With an exchange the topic is the routing key. For an exchange of the type `topic` a subscriber can use patterns: `*` stands for one word, `#` for any number of words. `message.topic` is the topic of the hook, and `getRoutingKey(message.metadata)` the routing key.

## Without an Exchange

A topic is then the name of a queue. The queue is created when it does not exist; an existing one is used as it is. A queue gives each message to one consumer only, so patterns and queues that already have a consumer are refused.

## Publish Options

| Option | Description |
|---|---|
| `routingKey` | Routing key, or the queue without an exchange. Default: the topic |
| `headers` | Headers of the message |
| `key` | `message.key` of the subscriber. It does not change the routing |

`publish()` resolves when the broker has confirmed the message. It fails with `ERR_PUBLISH` after 10 s without an answer.
