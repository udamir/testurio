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
  'orders.*': { orderId: string };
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
| `usePatterns` | `false` | The topics of subscribers are patterns, such as `orders.*` |
| `redisOptions` | — | Other options of `ioredis` |

- Redis has no headers and keys. The message on the channel is therefore `{ payload, key?, headers?, timestamp }`, and a subscriber reads messages of other programs only in this form.
- Redis keeps no messages: one that is published while nobody is subscribed is lost, and the test case has the warning `WARN_NO_RECEIVER`.
- `publish()` fails with `ERR_PUBLISH` after 10 s without an answer. `commandTimeout` in `redisOptions` replaces this limit.

A wrong or unknown option throws `ERR_INVALID_OPTION`.
