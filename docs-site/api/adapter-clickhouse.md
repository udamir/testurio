# @testurio/adapter-clickhouse

ClickHouse as a `DataSource`, over HTTP.

```bash
npm install @testurio/adapter-clickhouse --save-dev
```

## ClickHouseAdapter

```typescript
import { DataSource, TestScenario, testCase } from 'testurio';
import { ClickHouseAdapter } from '@testurio/adapter-clickhouse';

const clickhouse = new DataSource('clickhouse', {
  adapter: new ClickHouseAdapter({ url: 'http://localhost:8123', database: 'default' }),
});

const scenario = new TestScenario({ name: 'Analytics', components: [clickhouse] });

const countEvents = testCase('count events', (test) => {
  const store = test.use(clickhouse);

  store.exec('create the table', (db) =>
    db.command({ query: 'CREATE TABLE events (id UInt32, name String) ENGINE = MergeTree() ORDER BY id' })
  );

  store.exec('insert events', (db) =>
    db.insert({
      table: 'events',
      values: [
        { id: 1, name: 'login' },
        { id: 2, name: 'logout' },
      ],
    })
  );

  store
    .exec('count', (db) => db.query<{ count: string }>({ query: 'SELECT count() AS count FROM events' }))
    .assert('2 events', ([row]) => Number(row.count) === 2);
});
```

| Option | Default | Description |
|---|---|---|
| `url` | — | For example `http://localhost:8123`, instead of `host` and `port` |
| `host`, `port` | `"localhost"`, `8123` | Address |
| `tls` | `false` | Use `https`. Only with `host` and `port` |
| `username`, `password` | `"default"`, `""` | Login |
| `database` | — | Default database |
| `requestTimeout` | that of `@clickhouse/client` | Limit for a request in ms |
| `maxOpenConnections` | `10` | Connections at the same time |
| `compression` | `{ request: false, response: true }` | Compression |
| `application` | — | Name in the query log |
| `clickhouseSettings` | — | Settings of ClickHouse for the session |
| `options` | — | Other options of `@clickhouse/client` |

A wrong or unknown option throws `ERR_INVALID_OPTION`.

## Client

`exec()` gets a `ClickHouseClientWrapper`:

| Method | Description |
|---|---|
| `query<T>({ query, query_params?, format?, abort_signal? })` | Rows of a `SELECT` as `T[]` |
| `insert<T>({ table, values, format? })` | Insert rows |
| `command({ query, query_params? })` | A statement without a result, such as `CREATE TABLE` |
| `ping()` | `true` when the server answers |
| `raw()` | The `ClickHouseClient`, for streams and formats such as CSV |

```typescript
const queries = testCase('queries', (test) => {
  const store = test.use(clickhouse);

  store
    .exec('find an event', (db) =>
      db.query<{ id: number; name: string }>({
        query: 'SELECT id, name FROM events WHERE id = {id:UInt32}',
        query_params: { id: 1 },
      })
    )
    .assert('is a login', (rows) => rows[0].name === 'login');

  store.exec('export as CSV', async (db) => {
    const result = await db.raw().query({ query: 'SELECT id, name FROM events', format: 'CSV' });
    return result.text();
  });
});
```

`getClickHouseClient()` of the adapter returns the `ClickHouseClient` outside of `exec()`.
