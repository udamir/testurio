# Installation

## Prerequisites

- **Node.js** 24.0.0 or higher
- With `skipLibCheck: false` in the tsconfig: `@types/node`, which the types of `ioredis`, `mongodb` and other clients use
- **npm**, **pnpm**, or **yarn** package manager

All packages work in ES module and in CommonJS projects.

## Install the Core Package

The core `testurio` package includes the framework essentials and the built-in HTTP protocol:

::: code-group

```bash [npm]
npm install testurio
```

```bash [pnpm]
pnpm add testurio
```

```bash [yarn]
yarn add testurio
```

:::

## Protocol Packages

Install additional protocol packages based on the protocols you need to test:

| Package | Protocol | Install |
|---------|----------|---------|
| `testurio` | HTTP | Included in core |
| `@testurio/protocol-grpc` | gRPC (Unary & Streaming) | `npm install @testurio/protocol-grpc` |
| `@testurio/protocol-ws` | WebSocket | `npm install @testurio/protocol-ws` |
| `@testurio/protocol-tcp` | TCP | `npm install @testurio/protocol-tcp` |

## Adapter Packages

For message queues and data sources, install the corresponding adapter packages. Each one brings its driver, such as `kafkajs` or `pg`, so there is nothing else to install.

### Message Queues

| Package | Service | Install |
|---------|---------|---------|
| `@testurio/adapter-kafka` | Apache Kafka | `npm install @testurio/adapter-kafka` |
| `@testurio/adapter-rabbitmq` | RabbitMQ | `npm install @testurio/adapter-rabbitmq` |
| `@testurio/adapter-redis` | Redis Pub/Sub | `npm install @testurio/adapter-redis` |
| `@testurio/codec-protobuf` | Protobuf messages for the adapters above | `npm install @testurio/codec-protobuf` |

### Data Sources

| Package | Service | Install |
|---------|---------|---------|
| `@testurio/adapter-redis` | Redis | `npm install @testurio/adapter-redis` |
| `@testurio/adapter-pg` | PostgreSQL | `npm install @testurio/adapter-pg` |
| `@testurio/adapter-mongo` | MongoDB | `npm install @testurio/adapter-mongo` |
| `@testurio/adapter-clickhouse` | ClickHouse | `npm install @testurio/adapter-clickhouse` |

## Browser

For [steps in a web page](/guide/browser), with Playwright:

```bash
npm install @testurio/browser playwright --save-dev
npx playwright install chromium
```

## CLI (Schema Generator)

The CLI generates type-safe Zod schemas and service interfaces from OpenAPI specs and `.proto` files:

```bash
npm install @testurio/cli --save-dev
```

If your project has `@biomejs/biome`, the CLI uses it to format the generated OpenAPI schemas.

## Reporter

For Allure HTML test reports:

```bash
npm install @testurio/reporter-allure
```

## Test Runner

`scenario.run()` was tested in plain Node scripts, `node:test`, Mocha 11, Playwright Test 1.66 and Jest 30. Your test has to [check the result](/guide/test-lifecycle#results). Jest needs `NODE_OPTIONS=--experimental-vm-modules`: without it, it cannot load `path-to-regexp`, which is only an ES module.

For [Vitest](https://vitest.dev) 5 there is a package that makes each test case a test:

```bash
npm install @testurio/vitest vitest --save-dev
```

```typescript
import { describe } from 'vitest';
import { scenarioTest } from '@testurio/vitest';
import { Client, HttpProtocol, Server } from 'testurio';

interface UserService {
  getUsers: {
    request: { method: 'GET'; path: '/users' };
    response: { code: 200; body: { id: number; name: string }[] };
  };
}

describe('User API', () => {
  const client = new Client('api', {
    protocol: new HttpProtocol<UserService>(),
    targetAddress: { host: 'localhost', port: 3000 },
  });

  const server = new Server('mock', {
    protocol: new HttpProtocol<UserService>(),
    listenAddress: { host: 'localhost', port: 3000 },
  });

  const test = scenarioTest({ components: [server, client] });

  test('should return users', (t) => {
    const api = t.use(client);
    const mock = t.use(server);

    api.request('getUsers', { method: 'GET', path: '/users' });
    mock.onRequest('getUsers', { method: 'GET', path: '/users' }).mockResponse(() => ({
      code: 200,
      body: [{ id: 1, name: 'Alice' }],
    }));
    api.onResponse('getUsers').assert((res) => res.body.length === 1);
  });
});
```

See [Test Runner](/guide/test-runner).

## Next Steps

- [Quick Start](/getting-started/quick-start) — Build your first test
- [Core Concepts](/getting-started/core-concepts) — Understand the framework fundamentals
