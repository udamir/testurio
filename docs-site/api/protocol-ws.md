# @testurio/protocol-ws

WebSocket for `AsyncClient` and `AsyncServer`.

```bash
npm install @testurio/protocol-ws --save-dev
```

## WebSocketProtocol

```typescript
import { AsyncClient, AsyncServer, TestScenario, testCase } from 'testurio';
import { WebSocketProtocol } from '@testurio/protocol-ws';

interface ChatService {
  clientMessages: {
    join: { roomId: string; userId: string };
  };
  serverMessages: {
    joined: { roomId: string; success: boolean };
  };
}

const client = new AsyncClient('ws', {
  protocol: new WebSocketProtocol<ChatService>(),
  targetAddress: { host: 'localhost', port: 8080, path: '/chat' },
});

const server = new AsyncServer('ws-mock', {
  protocol: new WebSocketProtocol<ChatService>(),
  listenAddress: { host: 'localhost', port: 8080 },
});

const scenario = new TestScenario({ name: 'Chat', components: [server, client] });
```

| Option | Default | Description |
|---|---|---|
| `codec` | `JsonCodec` | [Codec](/advanced/custom-codec) of the messages |
| `schema` | — | [Schemas](/guide/schema-validation) of the messages |
| `timeout` | `5000` | Limit for opening a connection in ms, `0` for none |
| `protocols` | — | Subprotocols. A client offers them; a server accepts the first one of the client that is in this list, without a list the first one |
| `maxLength` | `104857600` (100 MB) | Longest message in bytes that is accepted, `0` for no limit. A longer one ends the connection |

A wrong or unknown option throws `ERR_INVALID_OPTION`.

A message is sent as the JSON text `{ "type": "join", "payload": { ... } }`. For another form write a [codec](/advanced/custom-codec#a-protocol-with-another-message-form).

## Connection Parameters

`connect()` and `autoConnect` take

| Field | Description |
|---|---|
| `headers` | Headers of the handshake |
| `query` | Query of the URL |
| `path` | Path of the URL, instead of the one of `targetAddress` |
| `protocols` | Subprotocols, instead of those of the protocol |

```typescript
const authorized = testCase('connect with a token', (test) => {
  test.use(client).connect({
    headers: { Authorization: 'Bearer token' },
    query: { version: '2' },
  });
});
```

If the server refuses the handshake, `connect()` fails with `ERR_CONNECT`, and the text has the HTTP status.

## Connection Context

A server accepts connections on every path. Matchers of `onConnection()` and `waitConnection()` get

| Field | Description |
|---|---|
| `path` | Path of the URL, without the query |
| `query` | Query of the URL |
| `headers` | Headers of the handshake, their names in lower case |
| `protocol` | Subprotocol of the connection, `""` for none |
| `remoteAddress` | IP address of the client |

```typescript
import type { WsConnectionContext } from '@testurio/protocol-ws';

const byPath = testCase('a chat connection', (test) => {
  test.use(client).connect();
  test.use(server).onConnection('chat', {
    matcher: (context) => (context as WsConnectionContext).path === '/chat',
  });
});
```

## End of a Connection

A server can end a connection with a close code and a text. The codes `1000` to `1003`, `1007` to `1014` and `3000` to `4999` are allowed. The hooks of the client get both:

```typescript
const kicked = testCase('the server ends the connection', (test) => {
  const ws = test.use(client);
  const mock = test.use(server);

  ws.connect();
  mock.onConnection('user');
  mock.disconnect('user', { code: 4001, message: 'kicked' });
  ws.waitDisconnect({ matcher: (reason) => reason.code === 4001 && reason.message === 'kicked' });
});
```

A connection that breaks without a close code fails the test case, unless a disconnect hook expects it.

## TLS

Set `tls` of the component, see [TLS](/api/core#tls).
