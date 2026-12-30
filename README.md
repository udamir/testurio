# Testurio

A declarative E2E/integration testing framework for distributed systems with multi-protocol support.

[![npm version](https://badge.fury.io/js/testurio.svg)](https://www.npmjs.com/package/testurio)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Ask DeepWiki](https://deepwiki.com/badge.svg)](https://deepwiki.com/udamir/testurio)

**[Read the full documentation](https://udamir.github.io/testurio/)**

## Features

- **Multi-Protocol Support** - HTTP, gRPC (Unary & Streaming), WebSocket, TCP
- **Message Queue Support** - Publisher/Subscriber for Kafka, RabbitMQ, Redis Pub/Sub
- **DataSource Integration** - Direct SDK access to Redis, PostgreSQL, MongoDB, ClickHouse
- **Browser Steps** - Click in a web page, and check and mock the requests behind it, with [Playwright](https://udamir.github.io/testurio/guide/browser)
- **Declarative API** - Write tests in execution order with clear, readable syntax
- **Component-Based** - Define clients, mocks, proxies, publishers, subscribers, and data sources as reusable components
- **Type-Safe** - Full TypeScript support with automatic type inference
- **Flow Testing** - Test complete request flows through your distributed system
- **Expected Disconnects** - State why a server ends a connection, for example the gRPC status of a stream
- **Flexible Mocking** - Mock responses, add delays, drop messages, or proxy through
- **Clear Failures** - Every error has a [code](https://udamir.github.io/testurio/api/errors) and says what arrived instead; warnings name mocks that were never used
- **Test Runner** - Run test cases with Vitest or `testurio run`: filter, retries, reports, cleanup on Ctrl+C
- **Own Components** - Build [components](https://udamir.github.io/testurio/advanced/extend) with typed steps for other protocols, programs or the API of a service
- **Schema Generation CLI** - Auto-generate Zod schemas and service interfaces from OpenAPI and `.proto` files

## Installation

```bash
npm install testurio --save-dev
```

### Skill for coding agents

A [skill](skills/testurio/SKILL.md) for Claude Code, Codex and other agents, with rules for tests that fail when the system is wrong:

```bash
npx skills add udamir/testurio
```

## Quick Start

```typescript
import { Client, expect, HttpProtocol, Server, TestScenario, testCase } from 'testurio';

// Describe the API once: requests, responses and mocks are checked against it
interface UserApi {
  getUser: {
    request: { method: 'GET'; path: '/users/{id}' };
    response: { code: 200; body: { id: number; name: string } };
  };
}

const server = new Server('backend', {
  protocol: new HttpProtocol<UserApi>(),
  listenAddress: { host: 'localhost', port: 3000 },
});

const client = new Client('api', {
  protocol: new HttpProtocol<UserApi>(),
  targetAddress: { host: 'localhost', port: 3000 },
});

const scenario = new TestScenario({
  name: 'User API',
  components: [server, client],
});

// Steps are written in the order of the message flow
const getUser = testCase('Get user by ID', (test) => {
  const api = test.use(client);
  const mock = test.use(server);

  api.request('getUser', { method: 'GET', path: '/users/1' });

  mock.onRequest('getUser', { method: 'GET', path: '/users/{id}' }).mockResponse((req) => ({
    code: 200,
    body: { id: Number(req.params.id), name: 'Alice' },
  }));

  api.onResponse('getUser').assert('Alice is returned', (res) => {
    expect(res.body).toEqual({ id: 1, name: 'Alice' });
  });
});

const result = await scenario.run(getUser);
if (!result.passed) process.exitCode = 1;
```

## Web Pages

[`@testurio/browser`](https://udamir.github.io/testurio/guide/browser) adds steps in a page to the same test:

```typescript
import { Browser, definePage, role } from '@testurio/browser';

const browser = new Browser('browser', { targetAddress: { host: 'localhost', port: 4000 } });

const checkout = definePage({
  path: '/checkout',
  elements: {
    amount: (page) => page.getByLabel('Amount'),
    pay: role('button', { name: 'Pay' }),
    status: (page) => page.locator('#status'),
  },
});

const pays = testCase('Pay an order', (test) => {
  const ui = test.use(browser).page(checkout);

  ui.open().fill('amount', '10').click('pay').expect('status').toHaveText('Paid');
});
```

## Packages

| Package                                                                                      | Description                          |
| -------------------------------------------------------------------------------------------- | ------------------------------------ |
| [`testurio`](https://www.npmjs.com/package/testurio)                                         | Core framework with HTTP protocol    |
| [`@testurio/protocol-grpc`](https://www.npmjs.com/package/@testurio/protocol-grpc)           | gRPC unary & streaming protocol      |
| [`@testurio/protocol-ws`](https://www.npmjs.com/package/@testurio/protocol-ws)               | WebSocket protocol                   |
| [`@testurio/protocol-tcp`](https://www.npmjs.com/package/@testurio/protocol-tcp)             | TCP protocol                         |
| [`@testurio/adapter-kafka`](https://www.npmjs.com/package/@testurio/adapter-kafka)           | Kafka adapter                        |
| [`@testurio/adapter-rabbitmq`](https://www.npmjs.com/package/@testurio/adapter-rabbitmq)     | RabbitMQ adapter                     |
| [`@testurio/adapter-redis`](https://www.npmjs.com/package/@testurio/adapter-redis)           | Redis adapter (Pub/Sub + DataSource) |
| [`@testurio/adapter-pg`](https://www.npmjs.com/package/@testurio/adapter-pg)                 | PostgreSQL adapter                   |
| [`@testurio/adapter-mongo`](https://www.npmjs.com/package/@testurio/adapter-mongo)           | MongoDB adapter                      |
| [`@testurio/adapter-clickhouse`](https://www.npmjs.com/package/@testurio/adapter-clickhouse) | ClickHouse adapter (HTTP)            |
| [`@testurio/browser`](https://www.npmjs.com/package/@testurio/browser)                       | Steps in a web page, with Playwright |
| [`@testurio/vitest`](https://www.npmjs.com/package/@testurio/vitest)                         | Test cases as tests of Vitest        |
| [`@testurio/reporter-allure`](https://www.npmjs.com/package/@testurio/reporter-allure)       | Allure reporter                      |
| [`@testurio/codec-protobuf`](https://www.npmjs.com/package/@testurio/codec-protobuf)         | Protobuf codec for message queues    |
| [`@testurio/cli`](https://www.npmjs.com/package/@testurio/cli)                               | CLI: schema generation, `testurio run` |

## Roadmap

See the [Roadmap](https://udamir.github.io/testurio/roadmap) for upcoming features.

## License

MIT
