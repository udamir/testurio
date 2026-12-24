# @testurio/protocol-grpc

gRPC protocol support for Testurio with unary (request/response) and streaming (bidirectional) modes.

```bash
npm install @testurio/protocol-grpc --save-dev
```

**Peer dependency:** `@grpc/grpc-js`, `@grpc/proto-loader`

## GrpcUnaryProtocol

Synchronous gRPC unary calls. Used with `Client` and `Server` components.

```typescript
import { GrpcUnaryProtocol } from '@testurio/protocol-grpc';

const protocol = new GrpcUnaryProtocol({
  protoPath: './proto/user.proto',
  packageName: 'user',
  serviceName: 'UserService',
});
```

### Constructor Options

| Option | Type | Description |
|--------|------|-------------|
| `protoPath` | `string` | Path to the `.proto` file |
| `packageName` | `string` | Protobuf package name |
| `serviceName` | `string` | gRPC service name |
| `schema` | `SyncSchemaInput` | _(optional)_ Zod schemas for runtime validation |

### Usage

```typescript
const client = new Client('grpc', {
  protocol: new GrpcUnaryProtocol<MyService>({
    protoPath: './proto/user.proto',
    packageName: 'user',
    serviceName: 'UserService',
  }),
  targetAddress: { host: 'localhost', port: 50051 },
});

const server = new Server('grpc-mock', {
  protocol: new GrpcUnaryProtocol<MyService>({
    protoPath: './proto/user.proto',
    packageName: 'user',
    serviceName: 'UserService',
  }),
  listenAddress: { host: 'localhost', port: 50051 },
});
```

### Type Definition

```typescript
interface UserService {
  GetUser: {
    request: { user_id: number };
    response: { user_id: number; name: string; email: string };
  };
  CreateUser: {
    request: { name: string; email: string };
    response: { user_id: number; name: string; email: string };
  };
}
```

## GrpcStreamProtocol

Bidirectional gRPC streaming. Used with `AsyncClient` and `AsyncServer` components.

```typescript
import { GrpcStreamProtocol } from '@testurio/protocol-grpc';

const protocol = new GrpcStreamProtocol({
  protoPath: './proto/chat.proto',
  packageName: 'chat',
  serviceName: 'ChatService',
});
```

### Constructor Options

| Option | Type | Description |
|--------|------|-------------|
| `protoPath` | `string` | Path to the `.proto` file |
| `packageName` | `string` | Protobuf package name |
| `serviceName` | `string` | gRPC service name |
| `schema` | `AsyncSchemaInput` | _(optional)_ Zod schemas for runtime validation |

### GrpcStreamConnectParams

Connection parameters passed via `connect()` during stream establishment:

```typescript
stream.connect({
  metadata: { authorization: 'Bearer token' },
});
```

| Field | Type | Description |
|-------|------|-------------|
| `metadata` | `Record<string, string \| string[]>` | gRPC metadata for auth and routing |

### Usage

```typescript
const client = new AsyncClient('stream', {
  protocol: new GrpcStreamProtocol<ChatMessages>({
    protoPath: './proto/chat.proto',
    packageName: 'chat',
    serviceName: 'ChatService',
  }),
  targetAddress: { host: 'localhost', port: 50051 },
});
```

### Expected Status

The disconnect hooks of `AsyncClient` receive the status that ends the stream:

```typescript
import { status } from '@grpc/grpc-js';

stream
  .waitDisconnect()
  .timeout(5000)
  .assert('UNAVAILABLE', (reason) => reason.code === status.UNAVAILABLE);
```

Without a disconnect hook, a status other than `OK` fails the test case.

An `AsyncServer` ends a stream with a chosen status: `server.disconnect('link', { code: status.UNAVAILABLE, message: 'server stops' })`.

### Proxy

An `AsyncServer` proxy opens the backend stream with the metadata of its client, and ends the stream of the client with the final status of the backend, after the events before it. A status other than `OK` fails the test case, unless a disconnect hook of an `AsyncClient` that is connected to the proxy expects it. For any other client, for example the program under test, `onBackendDisconnect()` of the proxy names the endings that are expected:

```typescript
test.use(proxy).onBackendDisconnect({ matcher: ({ code }) => code === status.UNAVAILABLE });
```

It covers any number of endings and does not fail when none comes. The client sees the status in every case.

### Telling Connections Apart

The matcher of `onConnection()` and `waitConnection()` receives the metadata of the call (names in lower case):

```typescript
server.onConnection('first', {
  matcher: (context) => (context as GrpcConnectionContext).metadata['client-id'] === 'c-1',
});
```

## Typing Modes

```typescript
// Loose — any method name accepted
new GrpcUnaryProtocol({ protoPath: '...', packageName: '...', serviceName: '...' });

// Explicit generic — only defined methods accepted
new GrpcUnaryProtocol<UserService>({ ... });

// Schema-first — types inferred, runtime validation
new GrpcUnaryProtocol({ ..., schema: userServiceSchema });
```
