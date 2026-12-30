# Proxy Mode Examples

A `Server` or `AsyncServer` with `listenAddress` and `targetAddress` is a proxy:

```
Client ──→ Proxy (listenAddress) ──→ Backend (targetAddress)
Client ←── Proxy ←────────────────── Backend
```

## Setup

```typescript
import { AsyncClient, AsyncServer, TestScenario, testCase } from 'testurio';
import { TcpProtocol } from '@testurio/protocol-tcp';

interface JobService {
  clientMessages: {
    run: { id: string; data: string };
  };
  serverMessages: {
    done: { id: string; result: string };
  };
}

const backend = new AsyncServer('backend', {
  protocol: new TcpProtocol<JobService>(),
  listenAddress: { host: 'localhost', port: 9100 },
});

const proxy = new AsyncServer('proxy', {
  protocol: new TcpProtocol<JobService>(),
  listenAddress: { host: 'localhost', port: 9101 },
  targetAddress: { host: 'localhost', port: 9100 }, // the backend
});

const client = new AsyncClient('client', {
  protocol: new TcpProtocol<JobService>(),
  targetAddress: { host: 'localhost', port: 9101 }, // the proxy
});

const scenario = new TestScenario({
  name: 'Proxy Mode',
  components: [backend, proxy, client],
});
```

## Look at Messages

A message without a hook on the proxy goes through unchanged. So does one whose hook only checks it:

```typescript
const inspect = testCase('look at a message', (test) => {
  const app = test.use(client);
  const gateway = test.use(proxy);
  const mock = test.use(backend);

  app.connect();
  app.sendMessage('run', { id: 'job-1', data: 'text' });

  gateway.waitMessage('run').assert((message) => message.data === 'text');
  mock.onMessage('run').mockEvent('done', (message) => ({ id: message.id, result: 'ok' }));

  app.waitEvent('done').assert((event) => event.id === 'job-1');
});

const inspected = await scenario.run(inspect);
if (!inspected.passed) process.exitCode = 1;
```

## Change Messages

```typescript
const change = testCase('change a message', (test) => {
  const app = test.use(client);
  const gateway = test.use(proxy);
  const mock = test.use(backend);

  app.connect();
  app.sendMessage('run', { id: 'job-2', data: 'text' });

  // To the backend
  gateway.onMessage('run').transform((message) => ({ ...message, data: `[proxy] ${message.data}` }));
  mock.onMessage('run').mockEvent('done', (message) => ({ id: message.id, result: message.data }));

  // Back to the client
  gateway.onEvent('done').transform((event) => ({ ...event, result: event.result.toUpperCase() }));
  app.waitEvent('done').assert((event) => event.result === '[PROXY] TEXT');
});

const changed = await scenario.run(change);
if (!changed.passed) process.exitCode = 1;
```

## HTTP Proxy

```typescript
import { Client, HttpProtocol, Server } from 'testurio';

interface UserApi {
  getUser: {
    request: { method: 'GET'; path: '/users/{id}' };
    response: { code: 200; body: { id: number; name: string } };
  };
}

const httpBackend = new Server('http-backend', {
  protocol: new HttpProtocol<UserApi>(),
  listenAddress: { host: 'localhost', port: 3000 },
});

const httpProxy = new Server('http-proxy', {
  protocol: new HttpProtocol<UserApi>(),
  listenAddress: { host: 'localhost', port: 3001 },
  targetAddress: { host: 'localhost', port: 3000 },
});

const httpClient = new Client('http-client', {
  protocol: new HttpProtocol<UserApi>(),
  targetAddress: { host: 'localhost', port: 3001 },
});

const httpScenario = new TestScenario({
  name: 'HTTP Proxy',
  components: [httpBackend, httpProxy, httpClient],
});

const throughProxy = testCase('through the proxy', (test) => {
  const api = test.use(httpClient);
  const gateway = test.use(httpProxy);
  const mock = test.use(httpBackend);

  api.request('getUser', { method: 'GET', path: '/users/1' });

  mock
    .onRequest('getUser', { method: 'GET', path: '/users/{id}' })
    .mockResponse(() => ({ code: 200, body: { id: 1, name: 'Alice' } }));

  // The answer of the backend, before the client gets it
  gateway
    .onResponse('getUser', { method: 'GET', path: '/users/{id}' })
    .transform((res) => ({ ...res, body: { ...res.body, name: res.body.name.toUpperCase() } }));

  api.onResponse('getUser').assert((res) => res.body.name === 'ALICE');
});

const forwarded = await httpScenario.run(throughProxy);
if (!forwarded.passed) process.exitCode = 1;
```

## Mock Some Requests

A hook with an answer keeps a request from the backend. All others go through:

```typescript
const selective = testCase('mock one user', (test) => {
  const api = test.use(httpClient);
  const gateway = test.use(httpProxy);
  const mock = test.use(httpBackend);

  gateway
    .onRequest('getUser', { method: 'GET', path: '/users/99' })
    .mockResponse(() => ({ code: 200, body: { id: 99, name: 'From the proxy' } }));

  mock
    .onRequest('getUser', { method: 'GET', path: '/users/{id}' })
    .mockResponse(() => ({ code: 200, body: { id: 1, name: 'From the backend' } }));

  api.request('getUser', { method: 'GET', path: '/users/99' }, 'mocked');
  api.onResponse('getUser', 'mocked').assert((res) => res.body.name === 'From the proxy');

  api.request('getUser', { method: 'GET', path: '/users/1' }, 'real');
  api.onResponse('getUser', 'real').assert((res) => res.body.name === 'From the backend');
});

const mixed = await httpScenario.run(selective);
if (!mixed.passed) process.exitCode = 1;
```

For a web page behind a proxy see [Browser](/guide/browser#a-first-test).

See [Proxy Mode](/guide/proxy-mode) for the rules.
