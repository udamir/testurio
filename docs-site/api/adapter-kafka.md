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

Kafka has no patterns: a hook names its topic. `waitMessageFrom([...])` waits for one of several.

## Publish Options

| Option | Default | Description |
|---|---|---|
| `key` | — | Key of the message |
| `headers` | — | Headers, as texts |
| `partition` | by the key | Partition, also one that was added during the run. When the broker does not have it, the step fails with `ERR_PUBLISH` and nothing of the batch is sent |
| `timestamp` | now | Time of the message in milliseconds |

```typescript
const withOptions = testCase('publishes with options', (test) => {
  test.use(publisher).publish('order-created', { orderId: 'ORD-2' }, { key: 'ORD-2', headers: { source: 'test' } });
  test.use(publisher).publishBatch('order-created', [
    { payload: { orderId: 'ORD-3' }, key: 'ORD-3' },
    { payload: { orderId: 'ORD-4' }, key: 'ORD-4' },
  ]);
  test.use(subscriber).waitMessage('order-created', { matcher: (message) => message.key === 'ORD-4' });
});
```

A batch is sent for each partition on its own. When the broker refuses one of them, the messages for the others are written, and the error names the entries that are not.

The payload `null` is sent as a tombstone, a message without a value. The codec does not see it. Allow it in the type of the topic, `{ name: string } | null`, and in its schema, `schema.nullable()`. See the [example](/examples/message-queues#deleted-records-on-kafka).

`publish()` fails with `ERR_PUBLISH` when the broker refuses the message.

## Received Messages

| Field | Description |
|---|---|
| `topic`, `payload` | Topic and decoded value. `null` for a tombstone |
| `key`, `headers` | As texts, when the message has them |
| `timestamp` | In milliseconds |
| `metadata` | `partition`, `offset`, `size`, `attributes` |

```typescript
const metadata = testCase('reads the partition', (test) => {
  test.use(subscriber)
    .waitMessage('order-created')
    .assert('partition 0', (message) => message.metadata.partition === 0);
});
```

`getKafkaPartition(message.metadata)` and `getKafkaOffset(message.metadata)` return the same values. `isKafkaMetadata()` tells for an [adapter that is chosen at run time](/guide/type-safety#adapter-chosen-at-run-time) whether the message came from Kafka.

See [Kafka Broker for Tests](/guides/kafka-test-broker) for a broker that answers fast.
