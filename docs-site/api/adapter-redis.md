# @testurio/adapter-redis

Redis as a `DataSource`, and Redis Pub/Sub for `Publisher` and `Subscriber`.

```bash
npm install @testurio/adapter-redis --save-dev
```

## RedisAdapter

For a `DataSource`. `exec()` gets the `Redis` client of `ioredis`.

```typescript
import { DataSource, testCase } from 'testurio';
import { RedisAdapter } from '@testurio/adapter-redis';

const redis = new DataSource('cache', {
  adapter: new RedisAdapter({ host: 'localhost', port: 6379 }),
});

const tc = testCase('cache test', (test) => {
  const cache = test.use(redis);

  cache.exec('seed data', async (client) => {
    await client.set('user:1', JSON.stringify({ name: 'Alice' }));
  });

  cache.exec('verify', async (client) => client.get('user:1'))
    .assert('should be cached', (data) => data !== null);
});
```

| Option | Default | Description |
|---|---|---|
| `host` | required | Host. Not needed when `options` has a `path` or `sentinels` |
| `port` | `6379` | Port |
| `password` | — | Password |
| `db` | `0` | Number of the database |
| `name` | — | Name of the connection |
| `tls` | `false` | Use TLS |
| `connectTimeout` | `5000` | Limit for the first connection in ms |
| `commandTimeout` | none | Limit for a command in ms |
| `maxRetriesPerRequest` | `3` | How often a command waits for a new connection |
| `options` | — | Other options of `ioredis` |

## RedisPubSubAdapter

For `Publisher` and `Subscriber`.

```typescript
import { Publisher, Subscriber, TestScenario } from 'testurio';
import { RedisPubSubAdapter } from '@testurio/adapter-redis';

interface OrderTopics {
  'orders.created': { orderId: string };
  'orders.shipped': { orderId: string; trackingId: string };
}

const pubsub = new RedisPubSubAdapter({ host: 'localhost', usePatterns: true });

const publisher = new Publisher<OrderTopics>('pub', { adapter: pubsub });
const subscriber = new Subscriber<OrderTopics>('sub', { adapter: pubsub });

const scenario = new TestScenario({ name: 'Orders', components: [publisher, subscriber] });

const announced = testCase('order is announced', (test) => {
  test.use(publisher).publish('orders.created', { orderId: 'ORD-1' });
  test.use(subscriber).waitMessage('orders.*').assert((message) => message.payload.orderId === 'ORD-1');
});
```

| Option | Default | Description |
|---|---|---|
| `host` | required | Host. Not needed when `redisOptions` has a `path` or `sentinels` |
| `port`, `password`, `db`, `name`, `tls` | | As for `RedisAdapter` |
| `usePatterns` | `false` | The names of a subscriber can be patterns: `*` for any text, `?` for one character, `[ab]` for one of several |
| `envelope` | `false` | Send [keys and headers](#keys-and-headers) together with the payload |
| `redisOptions` | — | Other options of `ioredis` |

- Redis keeps no messages: one that is published while nobody is subscribed is lost, and the test case has the warning `WARN_NO_RECEIVER`.
- `publish()` fails with `ERR_PUBLISH` after 10 s without an answer. `commandTimeout` in `redisOptions` replaces this limit.
- Every hook that fits gets a message once, also when several patterns fit. See [Patterns](/guide/components#patterns). This holds for Redis and Valkey, which send the copies of a message directly behind each other; while the server is blocked, the first message of a channel can wait for it.
- For Redis Streams and lists use a `DataSource`, see the [example](/examples/message-queues#redis-streams).

A wrong or unknown option throws `ERR_INVALID_OPTION`.

### Received Messages

The message on the channel is the payload, as the codec writes it. By default this is JSON, which every other Redis client can read and send.

| Field | Description |
|---|---|
| `topic` | The channel, also in a hook for a pattern |
| `payload` | The decoded message |
| `metadata` | `channel`, `pattern`, `isPattern`. When several names of the test case fit, `pattern` is the one that was subscribed first |

`getChannel()`, `getPattern()` and `isPatternSubscription()` take `message.metadata` and return the same values. `isRedisPubSubMetadata()` tells for an [adapter that is chosen at run time](/guide/type-safety#adapter-chosen-at-run-time) whether the message came from Redis.

### Keys and Headers

Redis Pub/Sub has no keys, headers and times. With `envelope: true` they travel together with the payload, as `{ payload, key?, headers?, timestamp }`:

```typescript
const enveloped = new RedisPubSubAdapter({ host: 'localhost', envelope: true });

const keyPublisher = new Publisher<OrderTopics>('key-pub', { adapter: enveloped });
const keySubscriber = new Subscriber<OrderTopics>('key-sub', { adapter: enveloped });

const withKey = testCase('message with a key', (test) => {
  test.use(keyPublisher).publish('orders.created', { orderId: 'ORD-2' }, { key: 'ORD-2', headers: { source: 'test' } });
  test.use(keySubscriber).waitMessage('orders.created').assert((message) => message.key === 'ORD-2');
});
```

Use it only when testurio is on both sides, or when your system uses this form itself. A message in another form then fails the test case with `ERR_DECODE`. Without `envelope: true` a `key` or `headers` does not compile, and the step fails with `ERR_INVALID_OPTION`.
