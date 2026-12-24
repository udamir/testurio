# @testurio/protocol-grpc

gRPC protocol support for Testurio with unary (request/response) and streaming modes.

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
  serviceName: 'user.v1.UserService',
});
```

### Constructor Options

| Option | Type | Description |
|--------|------|-------------|
| `protoPath` | `string \| string[]` | Path to the `.proto` file, or to several. Imports are searched in the folders of the files and in those above |
| `serviceName` | `string` | Service that a client calls, with or without its package. Default: the first service of the files |
| `timeout` | `number` | Limit for the response of a call in ms. Default: none |
| `channelOptions` | `grpc.ChannelOptions` | Options of `@grpc/grpc-js` for clients and servers, such as `grpc.max_receive_message_length` |
| `schema` | `SyncSchemaInput` | _(optional)_ Zod schemas for runtime validation |

### Usage

```typescript
const client = new Client('grpc', {
  protocol: new GrpcUnaryProtocol<MyService>({
    protoPath: './proto/user.proto',
    serviceName: 'user.v1.UserService',
  }),
  targetAddress: { host: 'localhost', port: 50051 },
});

const server = new Server('grpc-mock', {
  protocol: new GrpcUnaryProtocol<MyService>({
    protoPath: './proto/user.proto',
    serviceName: 'user.v1.UserService',
  }),
  listenAddress: { host: 'localhost', port: 50051 },
});
```

### Type Definition

The message is always in `payload`:

```typescript
interface UserService {
  GetUser: {
    request: { payload: { user_id: number } };
    response: { payload: { user_id: number; name: string; email: string } };
  };
  CreateUser: {
    request: { payload: { name: string; email: string } };
    response: { payload: { user_id: number; name: string; email: string } };
  };
}
```

### Requests and Responses

A request is `{ payload, metadata?, timeout? }`. A response has these fields:

| Field | Type | Description |
|-------|------|-------------|
| `payload` | message | Missing when the call ended with a status other than `OK` |
| `code` | `number` | Status of the call, `0` for `OK` |
| `details` | `string` | Text of the status |
| `metadata`, `trailers` | `Record<string, value \| value[]>` | Texts, and Buffers for names that end with `-bin` |

A status other than `OK` reaches the handlers of `onResponse()` and `waitResponse()`. Without a handler the step fails with it:

```typescript
import { status } from '@grpc/grpc-js';

api.onResponse('GetUser').assert('NOT_FOUND', (res) => res.code === status.NOT_FOUND);
```

A mock answers with a message or with a status:

```typescript
backend.onRequest('GetUser').mockResponse(({ payload }) => ({
  payload: { user_id: payload.user_id, name: 'Alice', email: 'alice@example.com' },
  metadata: { 'x-request-id': 'r-1' },
}));

backend.onRequest('GetUser').mockResponse(() => ({ code: status.NOT_FOUND, details: 'no such user' }));
```

[Shape of gRPC Messages](/migration/grpc-message-shape) shows how to change tests from before this form.

A method without a mock ends with `UNIMPLEMENTED`. A proxy passes the status, metadata and trailers of its backend on.

Before a message is sent, it is compared with the `.proto` files: a field that they do not have is a warning, a value that the field cannot hold fails the step.

## GrpcStreamProtocol

Streams of gRPC in all three shapes. Used with `AsyncClient` and `AsyncServer` components.

```typescript
import { GrpcStreamProtocol } from '@testurio/protocol-grpc';

const protocol = new GrpcStreamProtocol({
  protoPath: './proto/chat.proto',
  serviceName: 'chat.v1.ChatService',
  methodName: 'Chat',
});
```

### Constructor Options

| Option | Type | Description |
|--------|------|-------------|
| `protoPath` | `string \| string[]` | Path to the `.proto` file, or to several |
| `serviceName` | `string` | Service that a client calls, with or without its package. Default: the first service of the files |
| `methodName` | `string` | Method that a client calls. A server serves all streams of its files |
| `timeout` | `number` | Limit for opening a stream in ms. Default: 5000 |
| `channelOptions` | `grpc.ChannelOptions` | Options of `@grpc/grpc-js` for clients and servers |
| `schema` | `AsyncSchemaInput` | _(optional)_ Zod schemas for runtime validation |

### Shapes

| Method | Client | Server |
|--------|--------|--------|
| `rpc M(stream A) returns (stream B)` | Sends messages and gets events in any order | The same |
| `rpc M(A) returns (stream B)` | `connect()`, then one `sendMessage()`, which starts the call | Any number of events, then `disconnect()` |
| `rpc M(stream A) returns (B)` | Any number of messages, then `disconnect()`. The answer comes as one event after it | One event, which also ends the call |

### Message Types

The type of a message is the field of its first `oneof` that is set, otherwise the name of the method. The payload is the whole message:

```typescript
// message ClientMessage { oneof message { Text text = 1; Typing typing = 2; } }
client.sendMessage('text', { text: { value: 'Hello' } });
```

### GrpcStreamConnectParams

Connection parameters passed via `connect()` during stream establishment:

```typescript
stream.connect({
  metadata: { authorization: 'Bearer token' },
});
```

| Field | Type | Description |
|-------|------|-------------|
| `metadata` | `Record<string, value \| value[]>` | gRPC metadata for auth and routing: texts, and Buffers for names that end with `-bin` |

### Usage

```typescript
const client = new AsyncClient('stream', {
  protocol: new GrpcStreamProtocol<ChatMessages>({
    protoPath: './proto/chat.proto',
    serviceName: 'chat.v1.ChatService',
    methodName: 'Chat',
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
new GrpcUnaryProtocol({ protoPath: '...', serviceName: '...' });

// Explicit generic — only defined methods accepted
new GrpcUnaryProtocol<UserService>({ ... });

// Schema-first — types inferred, runtime validation
new GrpcUnaryProtocol({ ..., schema: userServiceSchema });
```
