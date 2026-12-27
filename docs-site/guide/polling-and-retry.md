# Polling & Retry

A distributed system often needs some time: a service becomes ready, a row lands in a database, a job completes. `.retry()` repeats a step until the result is there.

<!-- snippet
import { Client, DataSource, HttpProtocol, Server, TestScenario, testCase } from 'testurio';
import { PostgresAdapter } from '@testurio/adapter-pg';

interface StatusApi {
  getStatus: {
    request: { method: 'GET'; path: '/status' };
    response: { code: 200 | 503; body: { ready: boolean } };
  };
}
const client = new Client('api', {
  protocol: new HttpProtocol<StatusApi>(),
  targetAddress: { host: 'localhost', port: 3000 },
});
const server = new Server('backend', {
  protocol: new HttpProtocol<StatusApi>(),
  listenAddress: { host: 'localhost', port: 3000 },
});
const db = new DataSource('db', { adapter: new PostgresAdapter({ connectionString: 'postgres://localhost/test' }) });
const scenario = new TestScenario({ name: 'Status', components: [server, client] });
-->

```typescript
const waitForReady = testCase('wait until ready', (test) => {
  const api = test.use(client);

  api
    .request('getStatus', { method: 'GET', path: '/status' })
    .retry((res) => res.code !== 200);

  api.onResponse('getStatus').assert((res) => res.body.ready);
});
```

It works for `request()` of a `Client` and for `exec()` of a `DataSource`.

## The Predicate

The predicate says whether to **go on**: `true` tries again, `false` ends the step with this result. Read it as "retry while the code is not 200".

An error that the predicate throws ends the step at once.

## Options

```typescript
const options = testCase('retry options', (test) => {
  const api = test.use(client);

  // At most 3 s
  api.request('getStatus', { method: 'GET', path: '/status' }).retry((res) => res.code !== 200, 3000);
  api.onResponse('getStatus');

  api
    .request('getStatus', { method: 'GET', path: '/status' })
    .retry((res) => res.code !== 200, { timeout: 3000, interval: 250, retryOnError: false });
  api.onResponse('getStatus');
});
```

| Option | Default | Description |
|---|---|---|
| `timeout` | `5000` | Limit for all attempts together, in ms |
| `interval` | `1000` | Pause between two attempts, in ms |
| `retryOnError` | `true` | Try again when an attempt fails, for example with a refused connection. `false`: the step fails with the first error |

## Databases

```typescript
const waitForRow = testCase('wait for the row', (test) => {
  test
    .use(db)
    .exec('find the order', async (client) => (await client.query("SELECT id FROM orders WHERE id = 'ORD-1'")).rows)
    .retry((rows) => rows.length === 0, { timeout: 10_000, interval: 200 })
    .assert('one order', (rows) => rows.length === 1);
});
```

`.timeout(ms)` limits the whole step, with all its attempts. The limit that is reached first counts.

The function also gets a `signal`, which is aborted when the step or the retry reaches its limit. Pass it to a driver that accepts one, so that the query ends as well:

```typescript
import { ClickHouseAdapter } from '@testurio/adapter-clickhouse';

const clickhouse = new DataSource('analytics', { adapter: new ClickHouseAdapter({ url: 'http://localhost:8123' }) });

const cancelled = testCase('slow query', (test) => {
  test
    .use(clickhouse)
    .exec('count events', (client, { signal }) =>
      client.query({ query: 'SELECT count() FROM events', abort_signal: signal })
    )
    .timeout(2000);
});
```

## Errors

| Code | Class | Text |
|---|---|---|
| `ERR_RETRY_TIMEOUT` | `RetryTimeoutError` | `Retry exhausted after 5012ms / 5 attempt(s) for ...`, with the last result and the last error |
| `ERR_STEP_TIMEOUT` | `TimeoutError` | `Step timeout after 2000ms: DataSource "db" exec("...")`, for `.timeout()` |

A `RetryTimeoutError` has the fields `attempts`, `elapsedMs`, `lastResult` and `lastError`.

## Which Result Counts

- `onResponse()` and `waitResponse()` get the response of the last attempt only. `assert()` of `exec()` runs once, with the last result.
- A request that is given as a function is built again for each attempt.
- A body that is a `ReadableStream` is read once, and each attempt sends the same bytes.

## A Mock That Becomes Ready

Count the calls in the mock:

```typescript
const becomesReady = testCase('ready at the third call', (test) => {
  const api = test.use(client);
  let calls = 0;

  test
    .use(server)
    .onRequest('getStatus', { method: 'GET', path: '/status' })
    .mockResponse(() => {
      calls++;
      return calls < 3 ? { code: 503, body: { ready: false } } : { code: 200, body: { ready: true } };
    });

  api
    .request('getStatus', { method: 'GET', path: '/status' })
    .retry((res) => res.code !== 200, { interval: 50 });
  api.onResponse('getStatus').assert((res) => res.body.ready);
});
```

The function of `testCase()` runs again for every run, so the counter starts at 0 each time.
