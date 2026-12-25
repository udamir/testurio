# @testurio/adapter-kafka

Kafka for `Publisher` and `Subscriber`.

```bash
npm install @testurio/adapter-kafka --save-dev
```

## KafkaAdapter

```typescript
import { Publisher, Subscriber, TestScenario, testCase } from 'testurio';
import { KafkaAdapter } from '@testurio/adapter-kafka';

interface OrderTopics {
  'order-created': { orderId: string };
}

const kafka = new KafkaAdapter({ brokers: ['localhost:9092'], testMode: true });

const publisher = new Publisher<OrderTopics>('pub', { adapter: kafka });
const subscriber = new Subscriber<OrderTopics>('sub', { adapter: kafka });

const scenario = new TestScenario({ name: 'Orders', components: [publisher, subscriber] });

const tc = testCase('order is published', (test) => {
  test.use(publisher).publish('order-created', { orderId: 'ORD-1' }, { key: 'ORD-1' });
  test.use(subscriber).waitMessage('order-created').assert((message) => message.payload.orderId === 'ORD-1');
});
```

| Option | Default | Description |
|---|---|---|
| `brokers` | required | Addresses of the brokers |
| `clientId` | `"testurio-kafka-adapter"` | Name of the client |
| `defaultSubscribeParams` | — | [Defaults for subscriptions](#subscriptions) |
| `testMode` | `false` | Shorter limits for local brokers |
| `connectionTimeout` | `10000`, `3000` with `testMode` | Limit for connecting in ms |
| `requestTimeout` | `30000` | Limit for a request in ms |
| `groupJoinTimeoutMs` | `30000`, `5000` with `testMode` | Limit for joining the consumer group. After it the step fails with `ConsumerJoinTimeoutError` |
| `ssl` | `false` | `true`, or the options of `node:tls` |
| `sasl` | — | For example `{ mechanism: 'plain', username, password }` |
| `logLevel` | `2` | Log of the Kafka client: `0` nothing, `1` errors, `2` warnings, `4` info, `5` debug |
| `kafkaOptions`, `producerOptions`, `consumerOptions` | — | Further options of the client, the producer and the consumers |

A wrong or unknown option throws `ERR_INVALID_OPTION`.

## Subscriptions

| Parameter | Default | Description |
|---|---|---|
| `fromBeginning` | `false` | Read a new topic from its beginning |
| `groupId` | a new group for each test case | Consumer group for all test cases. Only in `defaultSubscribeParams` |

Leave `groupId` out unless the test is about consumer groups. With one, Kafka gives each message to only one of the test cases that run at the same time.

A test case subscribes to the topics of all its hooks before its first step. For a topic with other parameters use `subscribe()`:

```typescript
const history = testCase('reads old messages', (test) => {
  const sub = test.use(subscriber);

  sub.subscribe('order-created', { fromBeginning: true });
  sub.waitMessage('order-created');
});
```

After the subscription every message that is published arrives. Topics that do not exist are created. To add a topic later, the consumer of the test case connects again.

The adapter deletes the groups that it has created at the end of a run.

## Metadata

```typescript
import { getKafkaOffset, getKafkaPartition } from '@testurio/adapter-kafka';

const metadata = testCase('reads the partition', (test) => {
  test.use(subscriber)
    .waitMessage('order-created')
    .assert('partition 0', (message) => getKafkaPartition(message.metadata) === 0)
    .assert('has an offset', (message) => getKafkaOffset(message.metadata) !== undefined);
});
```

See [Kafka Broker for Tests](/guides/kafka-test-broker) for a broker that answers fast.
