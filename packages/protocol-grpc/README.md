# @testurio/protocol-grpc

gRPC protocol adapter for [Testurio](https://github.com/udamir/testurio) - supports both unary and streaming RPCs.

## Installation

```bash
npm install @testurio/protocol-grpc
```

## Usage

### Unary gRPC

```typescript
import { TestScenario, testCase, Server, Client } from 'testurio';
import { GrpcUnaryProtocol } from '@testurio/protocol-grpc';

interface UserService {
  GetUser: {
    request: { payload: { user_id: number } };
    response: { payload: { user_id: number; name: string } };
  };
}

const grpcClient = new Client('api', {
  protocol: new GrpcUnaryProtocol<UserService>({ protoPath: 'user.proto', serviceName: 'UserService' }),
  targetAddress: { host: 'localhost', port: 5000 },
});

const grpcServer = new Server('backend', {
  protocol: new GrpcUnaryProtocol<UserService>({ protoPath: 'user.proto' }),
  listenAddress: { host: 'localhost', port: 5000 },
});

const scenario = new TestScenario({
  name: 'gRPC User Service Test',
  components: [grpcServer, grpcClient],
});

const tc = testCase('GetUser RPC', (test) => {
  const api = test.use(grpcClient);
  const backend = test.use(grpcServer);

  api.request('GetUser', { payload: { user_id: 42 } });

  backend.onRequest('GetUser').mockResponse(({ payload }) => ({
    payload: { ...payload, name: 'John Doe' },
  }));

  api.onResponse('GetUser').assert((res) => res.payload.name === 'John Doe');
});
```

### Streaming gRPC

```typescript
import { AsyncClient, AsyncServer } from 'testurio';
import { GrpcStreamProtocol } from '@testurio/protocol-grpc';

const streamClient = new AsyncClient('stream', {
  protocol: new GrpcStreamProtocol({ protoPath: 'chat.proto', serviceName: 'ChatService', methodName: 'Chat' }),
  targetAddress: { host: 'localhost', port: 5001 },
});

const streamServer = new AsyncServer('backend', {
  protocol: new GrpcStreamProtocol({ protoPath: 'chat.proto' }),
  listenAddress: { host: 'localhost', port: 5001 },
});
```

## Protocols

| Protocol             | Type  | Use Case                     |
| -------------------- | ----- | ---------------------------- |
| `GrpcUnaryProtocol`  | Sync  | gRPC unary calls             |
| `GrpcStreamProtocol` | Async | gRPC streams of all shapes   |

## License

MIT
