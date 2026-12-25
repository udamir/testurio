# @testurio/protocol-grpc

gRPC for `Client` and `Server` (one answer), and for `AsyncClient` and `AsyncServer` (streams).

```bash
npm install @testurio/protocol-grpc --save-dev
```

<!-- snippet
import { AsyncClient, AsyncServer, Client, Server, testCase } from 'testurio';
import type { AsyncClientStepBuilder, AsyncServerStepBuilder, SyncClientStepBuilder, SyncServerStepBuilder } from 'testurio';
import { userServiceSchema } from './service.schema';
-->

## GrpcUnaryProtocol

```typescript
import { GrpcUnaryProtocol } from '@testurio/protocol-grpc';

interface UserService {
  GetUser: {
    request: { payload: { user_id: number } };
    response: { payload: { user_id: number; name: string } };
  };
}

const users = new GrpcUnaryProtocol<UserService>({
  protoPath: './proto/user.proto',
  serviceName: 'user.v1.UserService',
});

const client = new Client('grpc', {
  protocol: users,
  targetAddress: { host: 'localhost', port: 50051 },
});

const server = new Server('grpc-mock', {
  protocol: users,
  listenAddress: { host: 'localhost', port: 50051 },
});
```

### Options

| Option | Type | Description |
|--------|------|-------------|
| `protoPath` | `string \| string[]` | Path to the `.proto` file, or to several. Imports are searched in the folders of the files and in those above |
| `serviceName` | `string` | Service that a client calls, with or without its package. Default: the first service of the files |
| `timeout` | `number` | Limit for the response of a call in ms. Default: none |
| `channelOptions` | `grpc.ChannelOptions` | Options of `@grpc/grpc-js` for clients and servers, such as `grpc.max_receive_message_length` |
| `schema` | `SyncSchemaInput` | [Schemas](/guide/schema-validation) of the messages |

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

declare const api: SyncClientStepBuilder<GrpcUnaryProtocol<UserService>>;

api.onResponse('GetUser').assert('NOT_FOUND', (res) => res.code === status.NOT_FOUND);
```

A mock answers with a message or with a status:

```typescript
declare const backend: SyncServerStepBuilder<GrpcUnaryProtocol<UserService>>;

backend.onRequest('GetUser').mockResponse(({ payload }) => ({
  payload: { user_id: payload.user_id, name: 'Alice' },
  metadata: { 'x-request-id': 'r-1' },
}));

// Another test case
backend.onRequest('GetUser').mockResponse(() => ({ code: status.NOT_FOUND, details: 'no such user' }));
```

[Shape of gRPC Messages](/migration/grpc-message-shape) shows how to change tests from before this form.

A method without a mock ends with `UNIMPLEMENTED`. A proxy passes the status, metadata and trailers of its backend on.

Before a message is sent, it is compared with the `.proto` files: a field that they do not have is a warning, a value that the field cannot hold fails the step.

## GrpcStreamProtocol

Streams of gRPC in all three shapes. Used with `AsyncClient` and `AsyncServer` components.

```typescript
import { GrpcStreamProtocol } from '@testurio/protocol-grpc';

interface ChatMessages {
  clientMessages: { text: { text: { value: string } } };
  serverMessages: { text: { text: { value: string } } };
}

const chat = new GrpcStreamProtocol<ChatMessages>({
  protoPath: './proto/chat.proto',
  serviceName: 'chat.v1.ChatService',
  methodName: 'Chat',
});

const streamClient = new AsyncClient('stream', {
  protocol: chat,
  targetAddress: { host: 'localhost', port: 50051 },
});

const streamServer = new AsyncServer('stream-mock', {
  protocol: chat,
  listenAddress: { host: 'localhost', port: 50051 },
});
```

### Options

| Option | Type | Description |
|--------|------|-------------|
| `protoPath` | `string \| string[]` | Path to the `.proto` file, or to several |
| `serviceName` | `string` | Service that a client calls, with or without its package. Default: the first service of the files |
| `methodName` | `string` | Method that a client calls. A server serves all streams of its files |
| `timeout` | `number` | Limit for opening a stream in ms. Default: 5000 |
| `channelOptions` | `grpc.ChannelOptions` | Options of `@grpc/grpc-js` for clients and servers |
| `schema` | `AsyncSchemaInput` | [Schemas](/guide/schema-validation) of the messages |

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
declare const stream: AsyncClientStepBuilder<GrpcStreamProtocol<ChatMessages>>;

stream.sendMessage('text', { text: { value: 'Hello' } });
```

### Connection Parameters

`connect()` takes the metadata of the call:

```typescript
stream.connect({
  metadata: { authorization: 'Bearer token' },
});
```

A value is a text, a list of texts, or a `Buffer` for a name that ends with `-bin`.

### Expected Status

The disconnect hooks of `AsyncClient` receive the status that ends the stream:

```typescript
stream
  .waitDisconnect()
  .timeout(5000)
  .assert('UNAVAILABLE', (reason) => reason.code === status.UNAVAILABLE);
```

Without a disconnect hook, a status other than `OK` fails the test case.

An `AsyncServer` ends a stream with a status: `server.disconnect('link', { code: status.UNAVAILABLE, message: 'server stops' })`.

### Proxy

An `AsyncServer` proxy opens the backend stream with the metadata of its client, and ends the stream of the client with the final status of the backend, after the events before it. A status other than `OK` fails the test case, unless a disconnect hook of an `AsyncClient` that is connected to the proxy expects it. For any other client, for example the program under test, `onBackendDisconnect()` of the proxy names the endings that are expected:

```typescript
declare const proxy: AsyncServerStepBuilder<GrpcStreamProtocol<ChatMessages>>;

proxy.onBackendDisconnect({ matcher: ({ code }) => code === status.UNAVAILABLE });
```

It covers any number of endings and does not fail when none comes. The client sees the status in every case.

### Telling Connections Apart

The matcher of `onConnection()` and `waitConnection()` receives the metadata of the call (names in lower case):

```typescript
import type { GrpcConnectionContext } from '@testurio/protocol-grpc';

declare const mock: AsyncServerStepBuilder<GrpcStreamProtocol<ChatMessages>>;

mock.onConnection('first', {
  matcher: (context) => (context as GrpcConnectionContext).metadata['client-id'] === 'c-1',
});
```

## Limits

See [Known Limits](/guide/limits#grpc).
