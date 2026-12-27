# WebSocket Examples

## Setup

```typescript
import { AsyncClient, AsyncServer, TestScenario, testCase } from 'testurio';
import { WebSocketProtocol } from '@testurio/protocol-ws';

interface ChatService {
  clientMessages: {
    join: { roomId: string; userId: string };
    message: { userId: string; text: string };
  };
  serverMessages: {
    joined: { roomId: string; userId: string };
    message: { userId: string; text: string };
    error: { code: number; message: string };
  };
}

const server = new AsyncServer('chat-backend', {
  protocol: new WebSocketProtocol<ChatService>(),
  listenAddress: { host: 'localhost', port: 8080 },
});

const client = new AsyncClient('chat-client', {
  protocol: new WebSocketProtocol<ChatService>(),
  targetAddress: { host: 'localhost', port: 8080 },
});

const scenario = new TestScenario({
  name: 'Chat',
  components: [server, client],
});
```

`clientMessages` are the messages that the client sends, `serverMessages` those that the server sends.

## Join a Room

```typescript
const join = testCase('join a room', (test) => {
  const ws = test.use(client);
  const mock = test.use(server);

  ws.connect();
  ws.sendMessage('join', { roomId: 'general', userId: 'alice' });

  mock.onMessage('join').mockEvent('joined', (message) => ({ roomId: message.roomId, userId: message.userId }));

  ws.waitEvent('joined').timeout(2000).assert((event) => event.roomId === 'general');
});

const joined = await scenario.run(join);
if (!joined.passed) process.exitCode = 1;
```

## Answer with an Error

```typescript
const unknownRoom = testCase('unknown room', (test) => {
  const ws = test.use(client);
  const mock = test.use(server);

  ws.connect();
  ws.sendMessage('join', { roomId: 'nowhere', userId: 'bob' });

  mock.onMessage('join').mockEvent('error', () => ({ code: 404, message: 'Room not found' }));

  ws.waitEvent('error').assert((event) => event.code === 404);
});

const refused = await scenario.run(unknownRoom);
if (!refused.passed) process.exitCode = 1;
```

## The Server Sends First

Give the connection a name, then send to it:

```typescript
const news = testCase('server sends first', (test) => {
  const ws = test.use(client);
  const mock = test.use(server);

  ws.connect();
  mock.onConnection('alice');
  mock.sendEvent('alice', 'message', { userId: 'system', text: 'Welcome' });

  ws.waitEvent('message').assert((event) => event.text === 'Welcome');
});

const welcomed = await scenario.run(news);
if (!welcomed.passed) process.exitCode = 1;
```

## Two Clients

`mockEvent()` answers only the client that has sent the message. `broadcast()` sends to all:

```typescript
const alice = new AsyncClient('alice', {
  protocol: new WebSocketProtocol<ChatService>(),
  targetAddress: { host: 'localhost', port: 8080 },
});

const bob = new AsyncClient('bob', {
  protocol: new WebSocketProtocol<ChatService>(),
  targetAddress: { host: 'localhost', port: 8080 },
});

const chat = new TestScenario({ name: 'Two users', components: [server, alice, bob] });

const talk = testCase('a message reaches both', (test) => {
  const mock = test.use(server);

  test.use(alice).connect();
  test.use(bob).connect();

  test.use(alice).sendMessage('message', { userId: 'alice', text: 'Hello Bob!' });
  mock.waitMessage('message').assert((message) => message.userId === 'alice');
  mock.broadcast('message', { userId: 'alice', text: 'Hello Bob!' });

  test.use(alice).waitEvent('message').assert((event) => event.text === 'Hello Bob!');
  test.use(bob).waitEvent('message').assert((event) => event.text === 'Hello Bob!');
});

const talked = await chat.run(talk);
if (!talked.passed) process.exitCode = 1;
```

## Path and Headers

```typescript
import type { WsConnectionContext } from '@testurio/protocol-ws';

const pathServer = new AsyncServer('path-server', {
  protocol: new WebSocketProtocol<ChatService>(),
  listenAddress: { host: 'localhost', port: 8081 },
});

const pathClient = new AsyncClient('path-client', {
  protocol: new WebSocketProtocol<ChatService>(),
  targetAddress: { host: 'localhost', port: 8081, path: '/ws/chat' },
});

const withHeaders = testCase('path and headers', (test) => {
  test.use(pathClient).connect({ headers: { Authorization: 'Bearer token' } });

  test.use(pathServer).onConnection('user', {
    matcher: (context) => {
      const { path, headers } = context as WsConnectionContext;
      return path === '/ws/chat' && headers.authorization === 'Bearer token';
    },
  });
});

const connected = await new TestScenario({
  name: 'Path and headers',
  components: [pathServer, pathClient],
}).run(withHeaders);
if (!connected.passed) process.exitCode = 1;
```

A server accepts connections on every path. The matcher checks it.
