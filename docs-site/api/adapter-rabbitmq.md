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
  'orders.shipped': { orderId: string; trackingId: string };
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
| `exchange` | — | Exchange for all messages. It is created when it does not exist. [Without it](#without-an-exchange) topics are queues |
| `exchangeType` | `"topic"` | `topic`, `direct`, `fanout` or `headers`. Only with an exchange |
| `durable` | `true` | The exchange survives a restart of the broker. The same as that of an existing exchange |
| `prefetch` | `1` | Messages that a consumer gets before it has acknowledged the earlier ones |
| `autoAck` | `true` | `false`: [acknowledge or reject](#acknowledging-messages) each message |
| `queueOptions` | — | Options of the queues that are created |
| `heartbeat` | what the broker suggests | In seconds, `0` for none |
| `socketOptions` | `{ timeout: 5000 }` | Options of the connection and of [TLS](#tls). `timeout` is the limit for connecting in ms |

A wrong or unknown option throws `ERR_INVALID_OPTION`.

## Topics

The topic of a message is its routing key. The type of the exchange decides which names of a subscriber fit:

| Exchange | A name fits when |
|---|---|
| `topic` | it is the routing key, or a pattern for it: `*` stands for one word, `#` for any number of words |
| `direct` | it is the routing key. `*` and `#` are ordinary characters |
| `fanout`, `headers` | always: every name that is subscribed gets every message |
| none | it is the name of the queue |

`message.topic` is always the routing key, also in a hook for a pattern. See [Patterns](/guide/components#patterns) for hooks with overlapping names.

## Without an Exchange

A topic is then the name of a queue. An existing queue is used as it is. One that does not exist is created durable, and deleted after its last consumer; `queueOptions` changes this. A queue gives each message to one consumer only, so patterns and queues that already have a consumer are refused.

## Acknowledging Messages

With `autoAck: true` the broker forgets a message as soon as it is sent. With `autoAck: false`:

- A message is acknowledged after its `onMessage()` hooks have run.
- It is rejected without requeue when one of them fails or when its schema refuses it. The broker then moves it to the dead letter queue, if there is one. The test case fails as well.
- A message for a wait step is acknowledged when it arrives, also when a check of the step fails later.
- A `matcher` that throws fails the test case, but the message is acknowledged.
- A message that was not decoded before the end of the test case stays in the queue.

## Publish Options

| Option | Description |
|---|---|
| `routingKey` | Routing key, or the queue without an exchange. Default: the topic |
| `headers` | Headers: texts, numbers and booleans. They keep their type |
| `key` | `message.key` of the subscriber. It does not change the routing |
| `contentType`, `contentEncoding` | Tell how the payload is written. Not set by default. They change nothing in the payload |
| `correlationId`, `replyTo` | Request and queue of a reply, see the [example](/examples/message-queues#request-and-reply) |
| `expiration` | After how many milliseconds in a queue the message expires |
| `messageId` | Default: a random one |
| `type`, `appId` | Kind of the message, and the program that sends it |
| `priority` | From 0 to 255, for a queue with priorities |

```typescript
const withOptions = testCase('publishes with options', (test) => {
  test.use(publisher).publish(
    'orders.created',
    { orderId: 'ORD-2' },
    { contentType: 'application/json', headers: { 'x-tries': 3 } }
  );
  test
    .use(subscriber)
    .waitMessage('orders.created')
    .assert('has its headers', (message) => message.metadata.properties.headers['x-tries'] === 3);
});
```

Texts of these options, names of headers and topics have at most 255 bytes. Messages are persistent.

`publish()` resolves when the broker has confirmed the message. It fails with `ERR_PUBLISH` after 10 s without an answer. When no queue got the message, the test case has the warning `WARN_NO_RECEIVER`.

## Received Messages

| Field | Description |
|---|---|
| `topic`, `payload` | Routing key, or the queue without an exchange, and the decoded payload |
| `key` | The `key` of a publisher of testurio |
| `headers` | All headers as texts, lists and tables as JSON |
| `timestamp` | In milliseconds. Missing when the sender gave none |
| `metadata.properties` | The properties as they were sent: `correlationId`, `replyTo`, `contentType`, ... `timestamp` is in seconds here |
| `metadata.properties.headers` | The headers with their own types. `x-death` of a dead letter is a list with `count`, `reason` and `queue` |
| `metadata.redelivered` | Whether the broker has sent the message before |
| `metadata.exchange`, `metadata.routingKey` | Where it was published. For a dead letter those that the broker used last |
| `metadata.subscriptionPattern` | The first name of the test case that fits |
| `metadata.consumerTag`, `metadata.deliveryTag` | Of the delivery |

`getRoutingKey()`, `getDeliveryTag()` and `isRedelivered()` take `message.metadata` and return the same values. `isRabbitMQMetadata()` tells for an [adapter that is chosen at run time](/guide/type-safety#adapter-chosen-at-run-time) whether the message came from RabbitMQ.

## TLS

Use a URL with `amqps://` and give the options of `node:tls` in `socketOptions`:

```typescript
import { readFileSync } from 'node:fs';

const secure = new RabbitMQAdapter({
  url: 'amqps://rabbit.example.com:5671',
  socketOptions: { ca: readFileSync('ca.crt', 'utf8') },
});
```

With an IP address in the URL add `servername`, the name in the certificate of the broker.
