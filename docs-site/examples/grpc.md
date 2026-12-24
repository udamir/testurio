# gRPC Examples

Practical examples for testing gRPC services with Testurio.

## Type-Safe Service Definition

gRPC service definitions follow the sync `request` / `response` shape, with RPC method names as the operation IDs and the message in `payload`. The same `interface` powers both the client (typed `request(...)` payloads) and the server (typed `mockResponse((req) => ...)` callbacks).

`GrpcStreamProtocol` uses the async `clientMessages` / `serverMessages` shape — see the streaming section below for an example.

If you're generating schemas from `.proto`, jump to [Schema-First gRPC](#schema-first-grpc) at the bottom of the page.

## Unary RPC

```typescript
import { Client, Server, TestScenario, testCase } from 'testurio';
import { GrpcUnaryProtocol } from '@testurio/protocol-grpc';

interface UserService {
  GetUser: {
    request: { payload: { user_id: number } };
    response: { payload: { id: number; name: string; email: string } };
  };
  CreateUser: {
    request: { payload: { name: string; email: string } };
    response: { payload: { id: number; name: string; email: string } };
  };
}

const PROTO_PATH = 'proto/user-service.proto';
const SERVICE_NAME = 'user.v1.UserService';

const grpcServer = new Server('grpc-backend', {
  protocol: new GrpcUnaryProtocol<UserService>({
    protoPath: PROTO_PATH,
    serviceName: SERVICE_NAME,
  }),
  listenAddress: { host: 'localhost', port: 50051 },
});

const grpcClient = new Client('grpc-client', {
  protocol: new GrpcUnaryProtocol<UserService>({
    protoPath: PROTO_PATH,
    serviceName: SERVICE_NAME,
  }),
  targetAddress: { host: 'localhost', port: 50051 },
});

const scenario = new TestScenario({
  name: 'User gRPC Service',
  components: [grpcServer, grpcClient],
});
```

### Get User

```typescript
const tc = testCase('Get user by ID', (test) => {
  const client = test.use(grpcClient);
  const server = test.use(grpcServer);

  server.onRequest('GetUser', { matcher: ({ payload }) => payload.user_id === 1 }).mockResponse(() => ({
    payload: { id: 1, name: 'Alice', email: 'alice@example.com' },
  }));

  client.request('GetUser', { payload: { user_id: 1 } });

  client.onResponse('GetUser').assert(({ payload }) => {
    return payload.id === 1 && payload.name === 'Alice';
  });
});
```

### Create User

```typescript
const tc = testCase('Create new user', (test) => {
  const client = test.use(grpcClient);
  const server = test.use(grpcServer);

  server.onRequest('CreateUser').mockResponse(({ payload }) => ({
    payload: { id: 100, name: payload.name, email: payload.email },
  }));

  client.request('CreateUser', { payload: { name: 'Bob', email: 'bob@example.com' } });

  client.onResponse('CreateUser').assert(({ payload }) => {
    return payload.name === 'Bob' && payload.email === 'bob@example.com';
  });
});
```

### Error Status

```typescript
import { status } from '@grpc/grpc-js';

const tc = testCase('Unknown user', (test) => {
  const client = test.use(grpcClient);
  const server = test.use(grpcServer);

  server.onRequest('GetUser').mockResponse(() => ({ code: status.NOT_FOUND, details: 'no such user' }));

  client.request('GetUser', { payload: { user_id: 404 } });

  client.onResponse('GetUser').assert('NOT_FOUND', (res) => res.code === status.NOT_FOUND);
});
```

### Shared Mock Responses with `init()`

```typescript
scenario.init((test) => {
  const server = test.use(grpcServer);

  server.onRequest('GetUser', { matcher: ({ payload }) => payload.user_id === 1 }).mockResponse(() => ({
    payload: { id: 1, name: 'Alice', email: 'alice@example.com' },
  }));

  server.onRequest('CreateUser').mockResponse(({ payload }) => ({
    payload: { id: 100, name: payload.name, email: payload.email },
  }));
});

// Test cases use the shared mocks
const tc = testCase('Get user by ID', (test) => {
  const client = test.use(grpcClient);

  client.request('GetUser', { payload: { user_id: 1 } });
  client.onResponse('GetUser').assert(({ payload }) => payload.name === 'Alice');
});
```

## Bidirectional Streaming

The type of a message is the field of its `oneof` that is set:

```protobuf
message ClientMessage {
  oneof message { ChatMessage chat = 1; }
}
message ServerMessage {
  oneof message { ChatEvent chat = 1; SystemEvent system = 2; }
}
service ChatService {
  rpc Chat(stream ClientMessage) returns (stream ServerMessage);
}
```

```typescript
import { AsyncClient, AsyncServer, TestScenario, testCase } from 'testurio';
import { GrpcStreamProtocol } from '@testurio/protocol-grpc';

interface ChatStream {
  clientMessages: {
    chat: { chat: { user_id: string; text: string } };
  };
  serverMessages: {
    chat: { chat: { user_id: string; text: string; timestamp: number } };
    system: { system: { text: string } };
  };
}

const streamServer = new AsyncServer('chat-server', {
  protocol: new GrpcStreamProtocol<ChatStream>({
    protoPath: 'proto/chat.proto',
    serviceName: 'chat.v1.ChatService',
    methodName: 'Chat',
  }),
  listenAddress: { host: 'localhost', port: 50052 },
});

const streamClient = new AsyncClient('chat-client', {
  protocol: new GrpcStreamProtocol<ChatStream>({
    protoPath: 'proto/chat.proto',
    serviceName: 'chat.v1.ChatService',
    methodName: 'Chat',
  }),
  targetAddress: { host: 'localhost', port: 50052 },
});

const tc = testCase('Chat stream', (test) => {
  const client = test.use(streamClient);
  const server = test.use(streamServer);

  server.onMessage('chat').mockEvent('chat', ({ chat }) => ({
    chat: { user_id: chat.user_id, text: `Echo: ${chat.text}`, timestamp: 1 },
  }));

  client.connect();
  client.sendMessage('chat', { chat: { user_id: 'alice', text: 'Hello!' } });

  client.waitEvent('chat').timeout(2000).assert(({ chat }) => chat.text === 'Echo: Hello!');
});
```

## Schema-First gRPC

```bash
testurio generate user-service.proto -o ./generated/user-service.schema.ts
```

```typescript
import { userServiceSchema } from './generated/user-service.schema';

const grpcServer = new Server('grpc-backend', {
  protocol: new GrpcUnaryProtocol({
    protoPath: PROTO_PATH,
    serviceName: SERVICE_NAME,
    schema: userServiceSchema,
  }),
  listenAddress: { host: 'localhost', port: 50051 },
});
```
