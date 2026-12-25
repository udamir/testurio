# Protocols

A protocol describes how messages travel. It holds no connections: each component makes its own from the protocol, and one protocol object may be used in several components.

<!-- snippet
import { AsyncServer, Client, HttpProtocol, JsonCodec, Server } from 'testurio';

interface UserApi {
  getUser: {
    request: { method: 'GET'; path: '/users/{id}' };
    response: { code: 200; body: { id: number; name: string } };
  };
}
-->

| Protocol | Package | Components | For |
|---|---|---|---|
| `HttpProtocol` | `testurio` | `Client`, `Server` | HTTP/1.1 |
| `GrpcUnaryProtocol` | `@testurio/protocol-grpc` | `Client`, `Server` | gRPC calls with one answer |
| `GrpcStreamProtocol` | `@testurio/protocol-grpc` | `AsyncClient`, `AsyncServer` | gRPC streams of all shapes |
| `WebSocketProtocol` | `@testurio/protocol-ws` | `AsyncClient`, `AsyncServer` | WebSocket |
| `TcpProtocol` | `@testurio/protocol-tcp` | `AsyncClient`, `AsyncServer` | Text and binary protocols over TCP |

Every protocol takes a type or a `schema`, see [Type Safety](/guide/type-safety).

## HTTP

```typescript
import { HttpProtocol } from 'testurio';

const http = new HttpProtocol<UserApi>({ timeout: 10_000 });
```

| Option | Default | Description |
|---|---|---|
| `schema` | — | [Schemas](/guide/schema-validation) of the operations |
| `timeout` | `30000` | Limit for a request in ms, `0` for none. `timeout` in the data of a request replaces it |
| `maxConnections` | `128` | Connections of a client to its server at the same time |

The requests and responses are described in the [API reference](/api/core#httpprotocol).

## gRPC

```typescript
import { GrpcStreamProtocol, GrpcUnaryProtocol } from '@testurio/protocol-grpc';

const users = new GrpcUnaryProtocol({ protoPath: 'user.proto', serviceName: 'UserService' });

const chat = new GrpcStreamProtocol({
  protoPath: 'chat.proto',
  serviceName: 'ChatService',
  methodName: 'Chat',
});
```

All options are in the [API reference](/api/protocol-grpc).

## WebSocket

```typescript
import { WebSocketProtocol } from '@testurio/protocol-ws';

interface ChatService {
  clientMessages: {
    join: { roomId: string; userId: string };
  };
  serverMessages: {
    joined: { roomId: string; success: boolean };
  };
}

const ws = new WebSocketProtocol<ChatService>();
```

A message is sent as `{ "type": "join", "payload": { ... } }`. All options are in the [API reference](/api/protocol-ws).

## TCP

```typescript
import { TcpProtocol } from '@testurio/protocol-tcp';

const tcp = new TcpProtocol<ChatService>({ delimiter: '\r\n' });
```

Messages have the same form as those of WebSocket, one in each line. Binary codecs need a length field, see the [API reference](/api/protocol-tcp).

## Codecs

`WebSocketProtocol` and `TcpProtocol` send JSON. Another codec changes this, for example to read dates:

```typescript
const withDates = new WebSocketProtocol<ChatService>({
  codec: new JsonCodec({
    reviver: (_key, value) =>
      typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) ? new Date(value) : value,
  }),
});
```

See [Custom Codecs](/advanced/custom-codec).

## Addresses

```typescript
const server = new Server('backend', {
  protocol: new HttpProtocol<UserApi>(),
  // Port 0 takes a free port
  listenAddress: { host: 'localhost', port: 0 },
});

const client = new Client('api', {
  protocol: new HttpProtocol<UserApi>(),
  // Asked after the server has started
  targetAddress: () => server.address,
});
```

`path` of a target address is the path of a WebSocket connection. HTTP does not use it.

## TLS

Every component has a `tls` option:

```typescript
import { readFileSync } from 'node:fs';

const secureServer = new Server('secure', {
  protocol: new HttpProtocol<UserApi>(),
  listenAddress: { host: 'localhost', port: 8443 },
  tls: { cert: readFileSync('server.crt', 'utf8'), key: readFileSync('server.key', 'utf8') },
});

const secureClient = new Client('secure-api', {
  protocol: new HttpProtocol<UserApi>(),
  targetAddress: { host: 'localhost', port: 8443 },
  tls: { ca: readFileSync('ca.crt', 'utf8') },
});
```

The certificate of the server is verified. All options are in the [API reference](/api/core#tls).
