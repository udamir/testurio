# DataSource Examples

Practical examples for testing with database and cache integrations.

## Overview

Testurio supports four DataSource adapters:

| Adapter    | Package                        | Client Type                                           |
| ---------- | ------------------------------ | ----------------------------------------------------- |
| Redis      | `@testurio/adapter-redis`      | ioredis `Redis`                                       |
| PostgreSQL | `@testurio/adapter-pg`         | pg `Pool`                                             |
| MongoDB    | `@testurio/adapter-mongo`      | mongodb `Db`                                          |
| ClickHouse | `@testurio/adapter-clickhouse` | `ClickHouseClientWrapper` (over `@clickhouse/client`) |

## Redis DataSource

```typescript
import { DataSource, TestScenario, testCase } from 'testurio';
import { RedisAdapter } from '@testurio/adapter-redis';

const cache = new DataSource('cache', {
  adapter: new RedisAdapter({
    host: 'localhost',
    port: 6379,
  }),
});

const redisScenario = new TestScenario({
  name: 'Redis Tests',
  components: [cache],
});

const cacheTest = testCase('Cache operations', (test) => {
  const redis = test.use(cache);

  redis.exec('set value', async (client) => {
    await client.set('user:1', JSON.stringify({ id: 1, name: 'Alice' }));
  });

  redis
    .exec('get value', async (client) => client.get('user:1'))
    .assert('value exists', (result) => result !== null);
});
```

## PostgreSQL DataSource

```typescript
import { PostgresAdapter } from '@testurio/adapter-pg';

const postgres = new DataSource('postgres', {
  adapter: new PostgresAdapter({
    host: 'localhost',
    port: 5432,
    database: 'testdb',
    user: 'postgres',
    password: 'password',
  }),
});

const postgresScenario = new TestScenario({
  name: 'PostgreSQL Tests',
  components: [postgres],
});

const postgresTest = testCase('Database operations', (test) => {
  const pg = test.use(postgres);

  pg.exec('create table', async (client) => {
    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL
      )
    `);
  });

  pg.exec('seed data', async (client) => {
    await client.query('INSERT INTO users (name) VALUES ($1)', ['Alice']);
  });

  pg.exec('verify', async (client) => {
    const result = await client.query('SELECT * FROM users WHERE name = $1', ['Alice']);
    return result.rows;
  }).assert('user exists', (rows) => rows.length === 1);
});
```

## MongoDB DataSource

```typescript
import { MongoAdapter } from '@testurio/adapter-mongo';

const documents = new DataSource('mongodb', {
  adapter: new MongoAdapter({
    uri: 'mongodb://localhost:27017',
    database: 'testdb',
  }),
});

const mongoScenario = new TestScenario({
  name: 'MongoDB Tests',
  components: [documents],
});

const mongoTest = testCase('Collection operations', (test) => {
  const mongo = test.use(documents);

  mongo.exec('seed data', async (client) => {
    await client.collection('users').insertOne({ name: 'Alice', age: 30 });
  });

  mongo.exec('verify', async (client) => {
    return client.collection('users').findOne({ name: 'Alice' });
  }).assert('user exists', (user) => user !== null);
});
```

## ClickHouse DataSource

```typescript
import { ClickHouseAdapter } from '@testurio/adapter-clickhouse';

const analytics = new DataSource('clickhouse', {
  adapter: new ClickHouseAdapter({
    url: 'http://localhost:8123',
    username: 'default',
    password: '',
    database: 'default',
  }),
});

const clickhouseScenario = new TestScenario({
  name: 'ClickHouse Tests',
  components: [analytics],
});

const clickhouseTest = testCase('DDL → insert → count', (test) => {
  const store = test.use(analytics);

  store.exec('create table', async (db) => {
    await db.command({
      query: `CREATE TABLE events (id UInt32, name String) ENGINE = MergeTree() ORDER BY id`,
    });
  });

  store.exec('insert rows', async (db) => {
    await db.insert<{ id: number; name: string }>({
      table: 'events',
      values: [
        { id: 1, name: 'login' },
        { id: 2, name: 'logout' },
      ],
    });
  });

  store
    .exec('count', async (db) => {
      const rows = await db.query<{ c: string }>({
        query: 'SELECT count() AS c FROM events',
      });
      return Number(rows[0].c);
    })
    .assert('two events', (n) => n === 2);

  store.exec('cleanup', async (db) => {
    await db.command({ query: 'DROP TABLE events' });
  });
});
```

## Combined: DataSource + HTTP API

A common pattern is testing an API that reads from or writes to a database:

```typescript
import { Client, HttpProtocol, Server } from 'testurio';

interface UserApi {
  getUser: {
    request: { method: 'GET'; path: '/users/{id}' };
    response: { code: 200; body: { id: number; name: string } };
  };
}

const server = new Server('backend', {
  protocol: new HttpProtocol<UserApi>(),
  listenAddress: { host: 'localhost', port: 4000 },
});

const client = new Client('api', {
  protocol: new HttpProtocol<UserApi>(),
  targetAddress: { host: 'localhost', port: 4000 },
});

const combinedScenario = new TestScenario({
  name: 'Cache + API',
  components: [cache, server, client],
});

const combinedTest = testCase('Populate cache then verify API', (test) => {
  const redis = test.use(cache);
  const api = test.use(client);
  const mock = test.use(server);

  // Step 1: Populate cache
  redis.exec('setup cache', async (client) => {
    await client.set('user:1', JSON.stringify({ id: 1, name: 'Alice' }));
  });

  // Step 2: Make API request
  api.request('getUser', { method: 'GET', path: '/users/1' });

  mock.onRequest('getUser', { method: 'GET', path: '/users/{id}' }).mockResponse(() => ({
    code: 200,
    body: { id: 1, name: 'Alice' },
  }));

  api.onResponse('getUser').assert((res) => res.body.name === 'Alice');

  // Step 3: Verify cache still holds data
  redis
    .exec('verify cache', async (client) => client.get('user:1'))
    .assert('cached', (result) => result !== null);
});
```

## Several Assertions

```typescript
const chained = testCase('several assertions', (test) => {
  const redis = test.use(cache);

  redis.exec('set user', (client) => client.set('user:test', JSON.stringify({ id: 99, name: 'Test User' })));

  redis
    .exec('get user', async (client) => JSON.parse((await client.get('user:test')) ?? 'null'))
    .assert('user exists', (user) => user !== null)
    .assert('id', (user) => user.id === 99)
    .assert('name', (user) => user.name === 'Test User');
});
```

## Timeout

`exec()` has no limit of its own. Set one with `.timeout(ms)`. The second argument has a `signal` that aborts at the limit:

```typescript
const limited = testCase('with a limit', (test) => {
  test
    .use(analytics)
    .exec('count', (db, { signal }) =>
      db.query<{ c: string }>({ query: 'SELECT count() AS c FROM system.numbers LIMIT 1', abort_signal: signal })
    )
    .timeout(1000);
});
```

After the limit the step fails with a `TimeoutError`. A call that does not use the signal goes on in the background.

## Polling

`.retry(predicate)` runs the callback again while the predicate returns `true`:

```typescript
const polling = testCase('wait for a row', (test) => {
  test
    .use(postgres)
    .exec('find the user', async (client) => {
      const { rows } = await client.query('SELECT * FROM users WHERE name = $1', ['Bob']);
      return rows;
    })
    .retry((rows) => rows.length === 0, { timeout: 10_000, interval: 200 })
    .assert('one user', (rows) => rows.length === 1);
});
```

Defaults: `timeout` 5000 ms, `interval` 1000 ms. See [Polling & Retry](/guide/polling-and-retry).
