# Installation

## Prerequisites

- **Node.js** 24.0.0 or higher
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

Testurio is test-runner agnostic. You can use it with any test runner, but it works especially well with [Vitest](https://vitest.dev):

```bash
npm install vitest --save-dev
```

Example with Vitest:

```typescript
import { describe, it, expect } from 'vitest';
import { TestScenario, testCase, Client, Server, HttpProtocol } from 'testurio';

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

  const scenario = new TestScenario({
    name: 'User API',
    components: [server, client],
  });

  it('should return users', async () => {
    const tc = testCase('get users', (test) => {
      const api = test.use(client);
      const mock = test.use(server);

      api.request('getUsers', { method: 'GET', path: '/users' });
      mock.onRequest('getUsers', { method: 'GET', path: '/users' }).mockResponse(() => ({
        code: 200,
        body: [{ id: 1, name: 'Alice' }],
      }));
      api.onResponse('getUsers').assert((res) => res.body.length === 1);
    });

    const result = await scenario.run(tc);
    expect(result.passed, result.testCases[0]?.error ?? result.error).toBe(true);
  });
});
```

## Next Steps

- [Quick Start](/getting-started/quick-start) — Build your first test
- [Core Concepts](/getting-started/core-concepts) — Understand the framework fundamentals
