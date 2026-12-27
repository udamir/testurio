# @testurio/adapter-redis

Redis adapter for [Testurio](https://github.com/udamir/testurio) DataSource and Publisher/Subscriber components.

## Installation

```bash
npm install @testurio/adapter-redis
```

## Data Source

```typescript
import { TestScenario, testCase, DataSource, Client, Server, HttpProtocol } from 'testurio';
import { RedisAdapter } from '@testurio/adapter-redis';

const cache = new DataSource('cache', {
  adapter: new RedisAdapter({ host: 'localhost', port: 6379 }),
});

const server = new Server('backend', {
  protocol: new HttpProtocol(),
  listenAddress: { host: 'localhost', port: 3000 },
});

const client = new Client('api', {
  protocol: new HttpProtocol(),
  targetAddress: { host: 'localhost', port: 3000 },
});

const scenario = new TestScenario({
  name: 'Cache Integration Test',
  components: [cache, server, client],
});

const tc = testCase('should use cached data', (test) => {
  const redis = test.use(cache);
  const api = test.use(client);
  const mock = test.use(server);

  // Setup cache
  redis.exec('populate cache', async (client) => {
    await client.set('user:123', JSON.stringify({ id: 123, name: 'John' }));
  });

  // API request
  api.request('getUser', { method: 'GET', path: '/users/123' });
  mock.onRequest('getUser', { method: 'GET', path: '/users/123' }).mockResponse(() => ({
    code: 200,
    body: { id: 123, name: 'John' },
  }));

  // Verify cache
  redis.exec('verify cache', async (client) => client.get('user:123'))
    .assert('user should be cached', (data) => data !== null);
});
```

### Configuration

```typescript
const configured = new RedisAdapter({
  host: 'localhost',       // Required
  port: 6379,
  password: 'secret',
  db: 0,
  tls: false,
  connectTimeout: 5000,    // Limit for the first connection in milliseconds
  commandTimeout: 1000,    // No limit by default
  maxRetriesPerRequest: 3, // How often a command waits for a new connection
  options: {},             // Other ioredis options, such as path or sentinels
});
```

### Client Type

The `exec` callback receives an `ioredis` `Redis` client instance.

## Pub/Sub

```typescript
import { TestScenario, testCase, Publisher, Subscriber } from 'testurio';
import { RedisPubSubAdapter } from '@testurio/adapter-redis';

const adapter = new RedisPubSubAdapter({
  host: 'localhost',   // Required
  port: 6379,
  usePatterns: true,   // Subscribers can use patterns, such as orders.*
  envelope: false,     // true: send the payload together with key, headers and time
  redisOptions: {},    // Other ioredis options. commandTimeout replaces the 10 s limit of publish()
});

interface Topics {
  'orders.created': { orderId: string };
}

const publisher = new Publisher<Topics>('pub', { adapter });
const subscriber = new Subscriber<Topics>('sub', { adapter });

const scenario = new TestScenario({
  name: 'Redis Pub/Sub Test',
  components: [subscriber, publisher],
});

const tc = testCase('should announce the order', (test) => {
  test.use(publisher).publish('orders.created', { orderId: '123' });
  test
    .use(subscriber)
    .waitMessage('orders.*')
    .timeout(5000)
    .assert('order 123 is announced', (message) => message.payload.orderId === '123');
});

const result = await scenario.run(tc);
if (!result.passed) process.exitCode = 1;
```

The message in Redis is the payload, here `{"orderId":"123"}`. For `key` and `headers` set `envelope: true`; then testurio has to be on both sides, or the other program has to [use the same form](https://udamir.github.io/testurio/api/adapter-redis).

`message.topic` is the real channel. Patterns need no entry in the type of the topics.

Redis gives a message only to those who are subscribed at that moment and does not keep it. It is lost while a subscriber reconnects.

## License

MIT
