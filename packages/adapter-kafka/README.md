# @testurio/adapter-kafka

Kafka adapter for the Publisher and Subscriber of [Testurio](https://github.com/udamir/testurio).

## Installation

```bash
npm install @testurio/adapter-kafka
```

## Usage

```typescript
import { TestScenario, testCase, Publisher, Subscriber } from 'testurio';
import { KafkaAdapter } from '@testurio/adapter-kafka';

interface Topics {
  events: { type: string; userId: string };
}

const adapter = new KafkaAdapter({ brokers: ['localhost:9092'] });

const publisher = new Publisher<Topics>('pub', { adapter });
const subscriber = new Subscriber<Topics>('sub', { adapter });

const scenario = new TestScenario({
  name: 'Kafka Messaging Test',
  components: [subscriber, publisher],
});

const tc = testCase('publishes and receives a message', (test) => {
  test.use(publisher).publish('events', { type: 'user.created', userId: '123' });
  test.use(subscriber).waitMessage('events').assert((message) => message.payload.type === 'user.created');
});

const result = await scenario.run(tc);
if (!result.passed) process.exitCode = 1;
```

Each test case has a consumer group of its own and subscribes to the topics of its hooks before the first step.

## Configuration

```typescript
const secured = new KafkaAdapter({
  brokers: ['localhost:9092'],
  clientId: 'my-tests',
  connectionTimeout: 10_000,
  requestTimeout: 30_000,
  ssl: true,
  sasl: { mechanism: 'plain', username: 'user', password: 'password' },

  // Shorter limits for a local broker
  testMode: true,

  // How long a subscription may wait for its consumer group
  groupJoinTimeoutMs: 5000,

  // Read new topics from their beginning
  defaultSubscribeParams: { fromBeginning: true },
});
```

All options are in the [documentation](https://udamir.github.io/testurio/api/adapter-kafka).

## Keys, Headers and Partitions

```typescript
const withKey = testCase('publishes with a key', (test) => {
  test.use(publisher).publish('events', { type: 'user.created', userId: '123' }, {
    key: '123',
    headers: { source: 'test' },
    partition: 0,
  });
  test
    .use(subscriber)
    .waitMessage('events')
    .assert('key', (message) => message.key === '123')
    .assert('partition', (message) => message.metadata.partition === 0);
});
```

The payload `null` sends a tombstone. For this the topic needs `null` in its type.

## License

MIT
