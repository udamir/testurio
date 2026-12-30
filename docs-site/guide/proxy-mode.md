# Proxy Mode

A `Server` or `AsyncServer` with both `listenAddress` and `targetAddress` is a **proxy**. It forwards the messages of its clients to the backend and the answers back.

```
Client → Proxy (hooks) → Backend
Client ← Proxy (hooks) ← Backend
```

Without hooks everything passes unchanged. A hook changes only what its handlers say:

| Handlers | Effect |
|---|---|
| `assert()`, `validate()` | The message is checked and forwarded |
| `transform()`, `proxy(fn)` | The changed message is forwarded |
| `delay()` | The message is forwarded later |
| `mockResponse()`, `mockEvent()` | The proxy answers, the backend sees nothing |
| `drop()` | Nothing is forwarded or answered |

## HTTP and gRPC Unary

```typescript
import { Client, HttpProtocol, Server, TestScenario, testCase } from 'testurio';

interface UserApi {
  getUser: {
    request: { method: 'GET'; path: '/users/{id}'; headers?: Record<string, string | string[]> };
    response: { code: 200; body: { id: number; name: string } };
  };
  deleteUser: {
    request: { method: 'DELETE'; path: '/users/{id}' };
    response: { code: 204 } | { code: 403; body: { error: string } };
  };
}

const getUser = { method: 'GET', path: '/users/{id}' } as const;

const backend = new Server('backend', {
  protocol: new HttpProtocol<UserApi>(),
  listenAddress: { host: 'localhost', port: 4000 },
});

// listenAddress and targetAddress make it a proxy
const proxy = new Server('proxy', {
  protocol: new HttpProtocol<UserApi>(),
  listenAddress: { host: 'localhost', port: 3000 },
  targetAddress: { host: 'localhost', port: 4000 },
});

// The client talks to the proxy
const client = new Client('api', {
  protocol: new HttpProtocol<UserApi>(),
  targetAddress: { host: 'localhost', port: 3000 },
});

const scenario = new TestScenario({
  name: 'Proxy Test',
  components: [backend, proxy, client],
});

scenario.init((test) => {
  test.use(backend).onRequest('getUser', getUser).mockResponse((req) => ({
    code: 200,
    body: { id: Number(req.params.id), name: 'Alice' },
  }));
});
```

The backend of a real test is usually the service under test instead of a mock.

### Inspect

```typescript
const inspect = testCase('inspect traffic', (test) => {
  const api = test.use(client);
  const px = test.use(proxy);

  api.request('getUser', { method: 'GET', path: '/users/1' });

  px.onRequest('getUser', getUser).assert('user 1 is asked for', (req) => req.params.id === '1');
  // onResponse() of a proxy gets the response of the backend
  px.onResponse('getUser', getUser).assert('backend knows the user', (res) => res.code === 200);

  api.onResponse('getUser').assert((res) => res.body.name === 'Alice');
});
```

### Change

```typescript
const change = testCase('change request and response', (test) => {
  const api = test.use(client);
  const px = test.use(proxy);

  api.request('getUser', { method: 'GET', path: '/users/1' });

  px.onRequest('getUser', getUser).transform((req) => ({
    ...req,
    headers: { ...req.headers, 'x-trace-id': 'test-123' },
  }));
  px.onResponse('getUser', getUser).transform((res) => ({
    ...res,
    body: { ...res.body, name: 'Bob' },
  }));

  api.onResponse('getUser').assert('changed by the proxy', (res) => res.body.name === 'Bob');
});
```

### Mock Some Requests

```typescript
const mockSome = testCase('answer deletes in the proxy', (test) => {
  const api = test.use(client);

  test
    .use(proxy)
    .onRequest('deleteUser', { method: 'DELETE', path: '/users/{id}' })
    .mockResponse(() => ({ code: 403, body: { error: 'Forbidden' } }));

  api.request('deleteUser', { method: 'DELETE', path: '/users/1' });
  api.onResponse('deleteUser').assert('is refused', (res) => res.code === 403);

  // Everything else reaches the backend
  api.request('getUser', { method: 'GET', path: '/users/1' });
  api.onResponse('getUser').assert('is served', (res) => res.code === 200);
});
```

### Host of the Caller

The backend gets its own address in the header `Host`. With `keepHost: true` it gets the one that the caller has used. A system needs that when it compares `Host` with `Origin`, or makes absolute redirects of it:

```typescript
const keeping = new Server('proxy', {
  protocol: new HttpProtocol<UserApi>({ keepHost: true }),
  listenAddress: { host: 'localhost', port: 3000 },
  targetAddress: { host: 'localhost', port: 4000 },
});
```

### WebSocket on the Same Port

An HTTP proxy passes a WebSocket connection on to the backend, and looks at neither the connection nor its messages. A refusal of the backend goes to the client as it is. When the backend cannot be reached, it is a request like any other: the test case fails, unless a hook answers. For hooks use a proxy with [`WebSocketProtocol`](#websocket-tcp-and-grpc-streams).

### When the Backend Fails

If the backend cannot be reached, the client gets `502`, on a timeout `504` (gRPC: `UNAVAILABLE` or `DEADLINE_EXCEEDED`), and the test case fails with `ERR_UPSTREAM`. After an error of the proxy itself the client gets `500` (gRPC: `INTERNAL`), and the test case fails with this error. Without a hook every test case that runs at this time fails.

## WebSocket, TCP and gRPC Streams

An `AsyncServer` opens a connection to the backend for each client. `onMessage()` gets what the client sends, `onEvent()` what the backend sends.

```typescript
import { AsyncClient, AsyncServer } from 'testurio';
import { TcpProtocol } from '@testurio/protocol-tcp';

interface JobService {
  clientMessages: { Job: { id: string; data: string } };
  serverMessages: { Result: { id: string; status: string; data: string } };
}

const jobBackend = new AsyncServer('job-backend', {
  protocol: new TcpProtocol<JobService>(),
  listenAddress: { host: 'localhost', port: 9100 },
});

const jobProxy = new AsyncServer('job-proxy', {
  protocol: new TcpProtocol<JobService>(),
  listenAddress: { host: 'localhost', port: 9101 },
  targetAddress: { host: 'localhost', port: 9100 },
});

const jobClient = new AsyncClient('job-client', {
  protocol: new TcpProtocol<JobService>(),
  targetAddress: { host: 'localhost', port: 9101 },
});

const jobs = new TestScenario({
  name: 'Jobs',
  components: [jobBackend, jobProxy, jobClient],
});

const changeBothWays = testCase('change both directions', (test) => {
  const tcp = test.use(jobClient);
  const px = test.use(jobProxy);

  test.use(jobBackend).onMessage('Job').mockEvent('Result', (job) => ({
    id: job.id,
    status: 'pending',
    data: job.data,
  }));

  tcp.connect();
  tcp.sendMessage('Job', { id: 'j-1', data: 'item' });

  px.onMessage('Job').transform((job) => ({ ...job, data: `[checked] ${job.data}` }));
  px.onEvent('Result').transform((event) => ({ ...event, status: 'done' }));

  tcp.waitEvent('Result').assert('changed twice', (event) => {
    return event.status === 'done' && event.data === '[checked] item';
  });
});

const jobResult = await jobs.run(changeBothWays);
if (!jobResult.passed) process.exitCode = 1;
```

Use `.drop()` for a message that must not reach the other side:

```typescript
const lostJob = testCase('a job gets lost', (test) => {
  const tcp = test.use(jobClient);

  test.use(jobProxy).onMessage('Job').assert('job arrives', (job) => job.id === 'j-2').drop();

  tcp.connect();
  tcp.sendMessage('Job', { id: 'j-2', data: 'item' });
});
```

A message that does not match the schema of a proxy fails the test case and is still forwarded.

## Choosing the Backend per Connection

`targetAddress` of an `AsyncServer` can be a function. It gets the context of the client connection and returns the address of the backend:

```typescript
import type { TcpConnectionContext } from '@testurio/protocol-tcp';

const isLocal = ({ remoteAddress }: TcpConnectionContext) => remoteAddress === '127.0.0.1';

const router = new AsyncServer('router', {
  protocol: new TcpProtocol<JobService>(),
  listenAddress: { host: 'localhost', port: 9102 },
  targetAddress: (context) => ({ host: 'localhost', port: isLocal(context) ? 9100 : 9200 }),
});
```

| Protocol | Context |
|---|---|
| gRPC streams | `metadata` |
| WebSocket | `path`, `query`, `headers`, `protocol`, `remoteAddress` |
| TCP | `remoteAddress`, `remotePort`, `certificate` |

Return a reason instead of an address to refuse the client. gRPC sends it as the status of the call, WebSocket as the close code and text:

```typescript
import { status } from '@grpc/grpc-js';
import { GrpcStreamProtocol } from '@testurio/protocol-grpc';

const backends = new Map([['client-1', { host: 'localhost', port: 50051 }]]);

const grpcRouter = new AsyncServer('grpc-router', {
  protocol: new GrpcStreamProtocol({ protoPath: 'chat.proto', serviceName: 'ChatService', methodName: 'Chat' }),
  listenAddress: { host: 'localhost', port: 50050 },
  targetAddress: ({ metadata }) => {
    const address = backends.get(String(metadata['client-id']));
    return address ?? { code: status.UNAVAILABLE, message: 'no backend for this client' };
  },
});
```

A function that throws fails the test case; a gRPC client then sees `INTERNAL`.

`targetAddress` of a `Client`, `Server` or `AsyncClient` may be a function without arguments. It is called when the address is needed, so it can read the port of a server that was started with port `0`:

```typescript
const anyPort = new Server('any-port', {
  protocol: new HttpProtocol<UserApi>(),
  listenAddress: { host: 'localhost', port: 0 },
});

const follower = new Client('follower', {
  protocol: new HttpProtocol<UserApi>(),
  targetAddress: () => anyPort.address,
});
```

## Keep a Proxy Running

A proxy that other systems use during all tests can stay up between the scenarios, see [Keep Components Running](/guide/kept-components).

## TLS

`tls` of a proxy is for its clients, `targetTls` for its backend. Without `targetTls` the proxy uses `tls` for both sides.
