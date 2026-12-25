# @testurio/adapter-mongo

MongoDB as a `DataSource`.

```bash
npm install @testurio/adapter-mongo --save-dev
```

## MongoAdapter

`exec()` gets the `Db` of the driver.

```typescript
import { DataSource, testCase } from 'testurio';
import { MongoAdapter } from '@testurio/adapter-mongo';

const mongo = new DataSource('mongodb', {
  adapter: new MongoAdapter({ uri: 'mongodb://localhost:27017', database: 'testdb' }),
});

const tc = testCase('user is stored', (test) => {
  const store = test.use(mongo);

  store.exec('insert a user', async (db) => {
    await db.collection('users').insertOne({ name: 'Alice' });
  });

  store.exec('find the user', async (db) => db.collection('users').findOne({ name: 'Alice' }))
    .assert('user exists', (user) => user !== null);
});
```

| Option | Default | Description |
|---|---|---|
| `uri` | — | For example `mongodb://localhost:27017`, instead of `host` and `port` |
| `host`, `port` | `"localhost"`, `27017` | Address |
| `database` | the one of the `uri` | Database |
| `username`, `password` | — | Login |
| `authSource` | the database of the address, or `"admin"` | Database with the user |
| `replicaSet` | — | Name of the replica set |
| `serverSelectionTimeoutMS` | `5000` | How long to look for a server at the start, in ms |
| `connectTimeoutMS`, `socketTimeoutMS` | `30000`, none | Limits of a connection in ms |
| `heartbeatFrequencyMS` | `10000` | How often the servers are checked, in ms |
| `maxPoolSize`, `minPoolSize` | `10`, `0` | Size of the pool |
| `tls` | `false` | Use TLS |
| `appName` | — | Name of the connection |
| `options` | — | Other options of the driver |

A wrong or unknown option throws `ERR_INVALID_OPTION`.
