# Architecture Deep Dive

Testurio's architecture is organized into six distinct layers, each with a single responsibility. Messages flow down through the layers on the way out and back up on the way in.

## Layer Diagram

```
┌──────────────────────────────────────────────────────────┐
│  Execution Layer                                         │
│  TestScenario, TestCase, StepExecutor                    │
│  Orchestrates component lifecycle and step execution     │
├──────────────────────────────────────────────────────────┤
│  Builder Layer                                           │
│  StepBuilders (Fluent API)                               │
│  Translates user DSL into Step objects                   │
├──────────────────────────────────────────────────────────┤
│  Hook Layer                                              │
│  Hook index, matching                                    │
│  Intercepts, transforms, and mocks messages              │
├──────────────────────────────────────────────────────────┤
│  Component Layer                                         │
│  Client, Server, AsyncClient, AsyncServer,               │
│  DataSource, Publisher, Subscriber                       │
│  High-level abstractions owning adapters                 │
├──────────────────────────────────────────────────────────┤
│  Protocol Layer                                          │
│  ISyncProtocol, IAsyncProtocol, IMQAdapter               │
│  Stateless adapter factories                             │
├──────────────────────────────────────────────────────────┤
│  Adapter Layer                                           │
│  HTTP, gRPC, WebSocket, TCP, Kafka, RabbitMQ,            │
│  Redis, PostgreSQL, MongoDB, ClickHouse adapters         │
│  Protocol-specific I/O operations                        │
└──────────────────────────────────────────────────────────┘
```

## Layers

### Execution Layer

**Location:** `packages/core/src/execution/`

Orchestrates the entire test lifecycle:

- **TestScenario** — Starts and stops the components and runs the test cases
- **TestCase** — Collects its steps from the builders
- **StepExecutor** — Runs the steps one after another

### Builder Layer

**Location:** `packages/core/src/components/*/*.step-builder.ts`

`test.use(component)` returns the step builder of the component. Each call of it adds a step; nothing runs yet. A step that has handlers returns a hook builder for the chain after it.

| Component | Step builder |
|---|---|
| `Client` | `SyncClientStepBuilder` |
| `Server` | `SyncServerStepBuilder` |
| `AsyncClient` | `AsyncClientStepBuilder` |
| `AsyncServer` | `AsyncServerStepBuilder` |
| `DataSource` | `DataSourceStepBuilder` |
| `Publisher` | `PublisherStepBuilder` |
| `Subscriber` | `SubscriberStepBuilder` |

### Hook Layer

**Location:** `packages/core/src/components/base/`

Each component keeps the hooks of the test cases that are running. A message goes to the hooks of its operation or type whose matcher accepts it, and their handlers run in the order in which they are written. The hooks of a test case are removed when it ends.

[Matching and Waiting](/guide/matching-and-waiting) has the rules.

### Component Layer

**Location:** `packages/core/src/components/`

High-level abstractions that own adapters and manage their lifecycle:

| Component | Protocol Type | Role |
|-----------|---------------|------|
| `Client` | Sync | Sends requests |
| `Server` | Sync | Mock server or proxy |
| `AsyncClient` | Async | Sends messages over persistent connections |
| `AsyncServer` | Async | Mock server or proxy for async protocols |
| `DataSource` | None | Direct SDK access to data stores |
| `Publisher` | MQ | Publishes messages to topics |
| `Subscriber` | MQ | Subscribes to and asserts on messages |

### Protocol Layer

**Location:** `packages/core/src/protocols/`, `packages/protocol-*/`

Stateless adapter factories. Protocols create adapters but hold no state:

- **ISyncProtocol** — Creates `ISyncServerAdapter` and `ISyncClientAdapter`
- **IAsyncProtocol** — Creates `IAsyncServerAdapter` and `IAsyncClientAdapter`
- **IMQAdapter** — Creates `IMQPublisherAdapter` and `IMQSubscriberAdapter`

### Adapter Layer

**Location:** Protocol and adapter packages

Protocol-specific I/O operations. Each adapter handles the actual network communication:

| Adapter | Technology |
|---------|------------|
| HTTP Server/Client | Node.js http |
| gRPC Unary/Stream | @grpc/grpc-js |
| WebSocket Server/Client | ws |
| TCP Server/Client | Node.js net |
| Kafka | kafkajs |
| RabbitMQ | amqplib |
| Redis | ioredis |
| PostgreSQL | pg |
| MongoDB | mongodb |
| ClickHouse | @clickhouse/client |

## Design Principles

### 1. Stateless Protocols

Protocols are adapter factories with no state. Components own adapters and manage their lifecycle. This means the same protocol instance can be shared across multiple components without side effects.

### 2. Component Ownership

Components own their adapters and manage start/stop. `TestScenario` calls `start()` and `stop()` on components, which in turn manage their adapters.

### 3. Hook Isolation

Hooks belong to a component and to a test case, so test cases do not see the hooks of each other.

When test cases run at the same time, a response belongs to the test case that has sent the request. A message from the network does not tell its test case, see [Test Cases in Parallel](/guide/matching-and-waiting#test-cases-in-parallel).

### 4. Server as Proxy

When `Server` or `AsyncServer` has both `listenAddress` and `targetAddress`, it automatically acts as a proxy — forwarding messages to the target while allowing hook interception.

### 5. Declarative Only

Inside `testCase()`, only builder methods are used. No async/await and no conditionals on results: the function only declares the steps, before any of them runs.

### 6. Hooks First

All hooks of a test case are registered before its first step runs. A mock therefore answers also when its step stands after the request.

## Test Execution Flow

```
TestScenario.run(testCases)
  ├── Start DataSource, Publisher, Subscriber (one by one)
  ├── Start mock servers, then proxies from the backend to the front
  ├── Start clients
  ├── Steps of init()
  ├── For each TestCase:
  │   ├── Register all hooks
  │   ├── Run the steps in order
  │   └── Remove the hooks
  ├── Steps of stop()
  └── Stop the components in reverse order
```

[Test Lifecycle](/guide/test-lifecycle) describes this in detail.

## Validation Flow

Schema validation operates at the Component layer:

```
Schema Registration:
  Protocol constructor → protocol.schema
  MQ component constructor → options.schema

Auto-Validation (at I/O boundaries):
  Outgoing → schema.parse(payload) → send
  Incoming → schema.parse(payload) → deliver to hooks

Explicit Validation (in handler chain):
  .validate()        → lookup schema from registry
  .validate(schema)  → use provided schema directly
```

## Monorepo Structure

```
packages/
├── core/              # testurio — Core framework (includes HTTP)
├── protocol-grpc/     # @testurio/protocol-grpc
├── protocol-ws/       # @testurio/protocol-ws
├── protocol-tcp/      # @testurio/protocol-tcp
├── adapter-redis/     # @testurio/adapter-redis
├── adapter-kafka/     # @testurio/adapter-kafka
├── adapter-rabbitmq/  # @testurio/adapter-rabbitmq
├── adapter-mongo/     # @testurio/adapter-mongo
├── adapter-pg/        # @testurio/adapter-pg
├── adapter-clickhouse/ # @testurio/adapter-clickhouse
├── codec-protobuf/    # @testurio/codec-protobuf
├── cli/               # @testurio/cli
├── browser/           # @testurio/browser
└── reporter-allure/   # @testurio/reporter-allure
```

The protocol, adapter, codec and reporter packages have `testurio` as a peer dependency.
