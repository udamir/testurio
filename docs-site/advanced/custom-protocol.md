# Custom Protocol

A protocol creates server and client adapters. It keeps no state: the components own the adapters and close them.

| Base class | Components | Examples |
|---|---|---|
| `BaseSyncProtocol` | `Client`, `Server` | HTTP, gRPC unary: one response for each request |
| `BaseAsyncProtocol` | `AsyncClient`, `AsyncServer` | WebSocket, TCP: messages in both directions |

The examples of this page use the memory of the process in place of a network. Your own code opens a socket where they use the `Map`.

## Request and Response

```typescript
import {
  type Address,
  BaseSyncProtocol,
  type ClientProtocolConfig,
  type ISyncClientAdapter,
  type ISyncProtocol,
  type ISyncServerAdapter,
  type RequestContext,
  type RequestOptions,
  type RequestOutcome,
  type ServerProtocolConfig,
  type SyncOperations,
} from 'testurio';

type Handler<TReq = unknown, TRes = unknown> = (
  operation: string,
  request: TReq,
  context?: RequestContext
) => Promise<RequestOutcome<TRes>>;

/** The "network": servers by their port */
const servers = new Map<number, MemoryServer>();

class MemoryServer implements ISyncServerAdapter {
  handler?: Handler;

  constructor(readonly address: Address) {
    if (servers.has(address.port)) throw new Error(`port ${address.port} is in use`);
    servers.set(address.port, this);
  }

  onRequest<TReq, TRes>(handler: Handler<TReq, TRes>) {
    this.handler = handler as Handler;
  }

  async stop() {
    servers.delete(this.address.port);
  }
}

class MemoryClient implements ISyncClientAdapter {
  constructor(private readonly target: Address) {}

  async request<TReq, TRes>(operation: string, data: TReq, options?: RequestOptions): Promise<TRes> {
    const handler = servers.get(this.target.port)?.handler;
    if (!handler) throw new Error('connection refused');

    const outcome = await handler(operation, data, { signal: options?.signal, unhandled: 'an error' });
    if (outcome.kind === 'answer') return outcome.response as TRes;
    if (outcome.kind === 'unhandled') throw new Error(`the server does not know "${operation}"`);
    // Dropped on purpose: no answer until the limit of the client
    return new Promise((_resolve, reject) => {
      options?.signal?.addEventListener('abort', () => reject(options.signal?.reason));
    });
  }

  async close() {}
}

export class MemoryProtocol<S extends SyncOperations = SyncOperations>
  extends BaseSyncProtocol<S>
  implements ISyncProtocol<S>
{
  readonly type = 'memory';

  async createServer({ listenAddress }: ServerProtocolConfig) {
    return new MemoryServer(listenAddress);
  }

  async createClient({ targetAddress }: ClientProtocolConfig) {
    return new MemoryClient(targetAddress);
  }
}
```

Use it like the protocols of Testurio:

```typescript
import { Client, Server, TestScenario, testCase } from 'testurio';

interface Calculator {
  add: { request: { a: number; b: number }; response: { sum: number } };
}

const server = new Server('calculator', {
  protocol: new MemoryProtocol<Calculator>(),
  listenAddress: { host: 'localhost', port: 1 },
});

const client = new Client('api', {
  protocol: new MemoryProtocol<Calculator>(),
  targetAddress: { host: 'localhost', port: 1 },
});

const scenario = new TestScenario({ name: 'Calculator', components: [server, client] });

const add = testCase('adds two numbers', (test) => {
  const api = test.use(client);

  api.request('add', { a: 1, b: 2 });
  test.use(server).onRequest('add').mockResponse(({ a, b }) => ({ sum: a + b }));
  api.onResponse('add').assert((res) => res.sum === 3);
});
```

### Rules

- `createServer()` resolves when the server listens. `address` is the real address, also when port `0` was asked for.
- The handler of `onRequest()` returns what becomes of the request:

| `kind` | Meaning |
|---|---|
| `answer` | Send `response` |
| `drop` | Send nothing, on purpose |
| `unhandled` | No hook wanted the request. Send the answer that your protocol has for this, as HTTP does with `404` |

- `request()` rejects when there is no response. If your protocol regards some answers as failures, as gRPC does with every status except `OK`, resolve with `{ ok: false, response, reason, code? }`.
- `request()` ends when `options.signal` is aborted, and after `options.timeout` ms if it is set. `timeout` in the data of a request is the limit that the user set for it.
- `close()` and `stop()` resolve when nothing is open any more.

### Optional Methods

| Member | Purpose |
|---|---|
| `schema` | Schemas for the [validation](/guide/schema-validation) |
| `createMessageTypeMatcher(operation, options)` | Make a matcher from the second argument of `onRequest()`, as HTTP does with the method and the path |
| `needsRoute` | `true` when a server does not learn the names of the operations, so that a hook needs these options |
| `checkRequest(request)`, `checkAnswer(answer)` | Find what is wrong with a request or an answer before it is sent |
| `checkMessage(operation, direction, message)` | Throw for a message that cannot be sent, and return the fields that would be lost |
| `noPathHint` | Set it when your protocol has no use for `path` of an address. Such a path is then refused, with this text as the hint |
| `requestForHooks(operation, request)` | The form in which the hooks of an operation get a request, as HTTP does with numbers in a query. Return the same object for the same request and operation |
| `requestForSchema(operation, request)` | The form in which a schema describes a request. Only the check sees it |
| `describeFailure(response)` | Text of an answer that is a failure and that no schema describes |

## Connections

A connection has an adapter on both sides, `IAsyncClientAdapter`:

```typescript
import { randomUUID } from 'node:crypto';
import {
  type AsyncMessages,
  BaseAsyncProtocol,
  type DisconnectReason,
  type IAsyncClientAdapter,
  type IAsyncProtocol,
  type IAsyncServerAdapter,
  type Message,
} from 'testurio';

const listeners = new Map<number, MemoryListener>();

class MemoryConnection implements IAsyncClientAdapter {
  readonly id = randomUUID();
  isConnected = true;
  peer?: MemoryConnection;
  private received: Message[] = [];
  private ending?: { reason?: DisconnectReason };
  private messageHandler?: (message: Message) => void;
  private closeHandler?: (reason?: DisconnectReason) => void;

  async send(message: Message) {
    if (!this.isConnected) throw new Error('the connection is closed');
    this.peer?.receive(structuredClone(message));
  }

  async close(reason?: DisconnectReason) {
    this.peer?.end(reason);
    this.end(reason);
  }

  // What came before a handler was set waits for it
  onMessage(handler: (message: Message) => void) {
    this.messageHandler = handler;
    for (const message of this.received.splice(0)) handler(message);
  }

  onClose(handler: (reason?: DisconnectReason) => void) {
    this.closeHandler = handler;
    if (this.ending) handler(this.ending.reason);
  }

  // Nothing can go wrong while the connection stays open
  onError() {}

  private receive(message: Message) {
    if (this.messageHandler) this.messageHandler(message);
    else this.received.push(message);
  }

  private end(reason?: DisconnectReason) {
    if (this.ending) return;
    this.isConnected = false;
    this.ending = { reason };
    this.closeHandler?.(reason);
  }
}

class MemoryListener implements IAsyncServerAdapter {
  private handler?: (connection: IAsyncClientAdapter) => void;
  private readonly connections = new Set<MemoryConnection>();

  constructor(readonly address: Address) {
    listeners.set(address.port, this);
  }

  onConnection(handler: (connection: IAsyncClientAdapter) => void) {
    this.handler = handler;
  }

  accept(client: MemoryConnection) {
    const own = new MemoryConnection();
    own.peer = client;
    client.peer = own;
    this.connections.add(own);
    this.handler?.(own);
  }

  async stop() {
    listeners.delete(this.address.port);
    for (const connection of this.connections) await connection.close();
  }
}

export class MemoryStreamProtocol<M extends AsyncMessages = AsyncMessages>
  extends BaseAsyncProtocol<M>
  implements IAsyncProtocol<M>
{
  readonly type = 'memory-stream';

  async createServer({ listenAddress }: ServerProtocolConfig) {
    return new MemoryListener(listenAddress);
  }

  async createClient({ targetAddress }: ClientProtocolConfig) {
    const listener = listeners.get(targetAddress.port);
    if (!listener) throw new Error('connection refused');
    const connection = new MemoryConnection();
    listener.accept(connection);
    return connection;
  }
}
```

A `Message` is `{ type, payload, traceId? }`.

```typescript
import { AsyncClient, AsyncServer } from 'testurio';

interface Echo {
  clientMessages: { ping: { seq: number } };
  serverMessages: { pong: { seq: number } };
}

const echoServer = new AsyncServer('echo', {
  protocol: new MemoryStreamProtocol<Echo>(),
  listenAddress: { host: 'localhost', port: 2 },
});

const echoClient = new AsyncClient('client', {
  protocol: new MemoryStreamProtocol<Echo>(),
  targetAddress: { host: 'localhost', port: 2 },
});

const echoScenario = new TestScenario({ name: 'Echo', components: [echoServer, echoClient] });

const echo = testCase('answers a ping', (test) => {
  const stream = test.use(echoClient);

  stream.connect();
  stream.sendMessage('ping', { seq: 1 });
  test.use(echoServer).onMessage('ping').mockEvent('pong', ({ seq }) => ({ seq }));
  stream.waitEvent('pong').assert((event) => event.seq === 1);
});
```

The event of this protocol arrives at once, before `waitEvent()` starts. The step accepts it all the same.

### Rules

- `createClient()` resolves when the connection is open. Its handlers are set after that, so keep everything that arrives earlier.
- `onConnection()` is called once for each connection. Its handlers are set during this call.
- `isConnected` is `false` as soon as nothing can be sent.
- The handler of `onClose()` is called exactly once, also after your own `close()`. Its reason is `{ code?, message?, error? }`. Set `error` when the end is a failure: it fails the test case unless a disconnect hook expects it.
- The handler of `onError()` is for errors that leave the connection open. An error that ends it goes to `onClose()` only.
- `context` is what a matcher of `onConnection()` gets. Name its type in the class: `BaseAsyncProtocol<M, TConnectParams, TContext>`. Without a name it is `unknown`.
- `forwardParams` are the parameters with which a proxy connects to its backend.
- `close(reason)` tells the other side the reason, if your protocol can send one. `checkDisconnect(reason)` of the protocol refuses reasons that cannot be sent.

The type of the parameters of `connect()` is the second type argument of `BaseAsyncProtocol`. The values come in `connectParams` of `createClient()`.

## Configuration

| Field | Description |
|---|---|
| `listenAddress` | Address of a server |
| `targetAddress` | Address for a client, also for the one that a proxy uses for its backend |
| `tls` | [TLS options](/api/core#tls) |
| `timeouts` | Limits for connecting and for requests |
| `connectParams` | Parameters of `connect()` |

A proxy needs nothing in the protocol: Testurio connects a server and clients of the protocol.

## Package

Name it `testurio-protocol-*` and let the user install `testurio`:

```json
{
  "peerDependencies": {
    "testurio": "^0.10.0 || ^0.11.0"
  }
}
```
