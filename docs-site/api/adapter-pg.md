# @testurio/adapter-pg

PostgreSQL as a `DataSource`.

```bash
npm install @testurio/adapter-pg --save-dev
```

## PostgresAdapter

`exec()` gets the `Pool` of `pg`.

```typescript
import { DataSource, testCase } from 'testurio';
import { PostgresAdapter } from '@testurio/adapter-pg';

const postgres = new DataSource('postgres', {
  adapter: new PostgresAdapter({
    host: 'localhost',
    database: 'testdb',
    user: 'postgres',
    password: 'password',
  }),
});

const tc = testCase('user is stored', (test) => {
  const db = test.use(postgres);

  db.exec('insert a user', async (pool) => {
    await pool.query('INSERT INTO users (name) VALUES ($1)', ['Alice']);
  });

  db.exec('find the user', async (pool) => (await pool.query('SELECT * FROM users WHERE name = $1', ['Alice'])).rows)
    .assert('one user', (rows) => rows.length === 1);
});
```

| Option | Default | Description |
|---|---|---|
| `host`, `port` | `"localhost"`, `5432` | Address |
| `database`, `user`, `password` | — | Database and login |
| `connectionString` | — | For example `postgres://user:password@localhost:5432/db`, instead of `host` and `port` |
| `max`, `min` | `10`, `0` | Size of the pool |
| `connectionTimeoutMillis` | `5000` | Limit for connecting in ms |
| `idleTimeoutMillis` | `10000` | When an unused connection is closed, in ms |
| `statementTimeout`, `queryTimeout` | none | Limits for a statement in ms, of the server and of the client |
| `ssl` | `false` | `true`, or the TLS options of `pg` |
| `applicationName` | — | Name of the connection |
| `options` | — | Other options of the pool |

A wrong or unknown option throws `ERR_INVALID_OPTION`.
