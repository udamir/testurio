# Subscriptions for Each Test Case

Since 0.7 every test case has its own subscription. Two test cases no longer share the position in a Kafka topic or the messages of a queue.

<!-- snippet
import { Subscriber, testCase } from 'testurio';
import { KafkaAdapter } from '@testurio/adapter-kafka';

const brokers = ['localhost:9092'];
-->

| Before | Since 0.7 |
|---|---|
| `adapter: await kafka.createSubscriber()` | `adapter: kafka` |
| `groupId`, `fromBeginning` of `KafkaAdapter` | `defaultSubscribeParams: { groupId, fromBeginning }` |
| `autoSubscribe: ['orders']` | leave it out |
| `startConsuming()` of an adapter of your own | the first `subscribe()` does it |
| `onMessage()` in `scenario.init()` | in a test case |

## The Adapter

Give the adapter itself to the component:

```ts fragment
// Before
const events = new Subscriber('events', { adapter: await kafka.createSubscriber() });
```

```typescript
const kafka = new KafkaAdapter({ brokers });
const events = new Subscriber('events', { adapter: kafka });
```

## Consumer Groups of Kafka

Without a `groupId` each test case gets a group of its own, which is deleted at the end of the run. To keep one group for all test cases:

```ts fragment
// Before
const shared = new KafkaAdapter({ brokers, groupId: 'events', fromBeginning: true });
```

```typescript
const shared = new KafkaAdapter({
  brokers,
  defaultSubscribeParams: { groupId: 'events', fromBeginning: true },
});
```

## Topics

The topics come from the hooks of the test case, and it subscribes to them before its first step. With `autoSubscribe: false` the test does it itself:

```typescript
const manual = new Subscriber('manual', { adapter: kafka, autoSubscribe: false });

const tc = testCase('subscribes later', (test) => {
  const sub = test.use(manual);

  sub.subscribe('orders', { fromBeginning: true });
  sub.subscribe(['orders', 'shipments']);
  sub.subscribe(); // the topics of all hooks
  sub.waitMessage('orders');
  sub.unsubscribe('orders');
});
```

An empty list is an error since 1.0. Before, it meant all topics.

## Hooks in `init()`

A hook of a `Subscriber` in `init()` or `stop()` throws `ERR_HOOK_OUTSIDE_TEST_CASE`. Put it into the test cases that need it:

```typescript
const ordersFlow = testCase('orders flow', (test) => {
  test.use(events).onMessage('orders').assert((message) => message.key !== undefined);
});
```
