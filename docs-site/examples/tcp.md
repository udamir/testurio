# TCP Examples

## Setup

```typescript
import { AsyncClient, AsyncServer, TestScenario, testCase } from 'testurio';
import { TcpProtocol } from '@testurio/protocol-tcp';

interface CommandService {
  clientMessages: {
    command: { name: string };
    ping: { seq: number };
  };
  serverMessages: {
    result: { status: string; data: string };
    pong: { seq: number };
    error: { code: number; message: string };
  };
}

const server = new AsyncServer('tcp-backend', {
  protocol: new TcpProtocol<CommandService>(),
  listenAddress: { host: 'localhost', port: 9000 },
});

const client = new AsyncClient('tcp-client', {
  protocol: new TcpProtocol<CommandService>(),
  targetAddress: { host: 'localhost', port: 9000 },
});

const scenario = new TestScenario({
  name: 'TCP Commands',
  components: [server, client],
});
```

Each message is one line of JSON unless you choose another [framing](/api/protocol-tcp) or [codec](/examples/custom-codecs).

## Command and Result

```typescript
const command = testCase('run a command', (test) => {
  const tcp = test.use(client);
  const mock = test.use(server);

  tcp.connect();
  tcp.sendMessage('command', { name: 'status' });

  mock.onMessage('command').mockEvent('result', (message) => ({ status: 'ok', data: `Ran ${message.name}` }));

  tcp.waitEvent('result').timeout(2000).assert((event) => event.data === 'Ran status');
});

const ran = await scenario.run(command);
if (!ran.passed) process.exitCode = 1;
```

## Answer with an Error

```typescript
const unknown = testCase('unknown command', (test) => {
  const tcp = test.use(client);
  const mock = test.use(server);

  tcp.connect();
  tcp.sendMessage('command', { name: 'fly' });

  mock.onMessage('command').mockEvent('error', () => ({ code: 400, message: 'Unknown command' }));

  tcp.waitEvent('error').assert((event) => event.code === 400);
});

const refused = await scenario.run(unknown);
if (!refused.passed) process.exitCode = 1;
```

## Length Field

For a service that writes the length of each message before it, set `lengthFieldLength` on both sides:

```typescript
const framed = { lengthFieldLength: 4 } as const;

const framedServer = new AsyncServer('framed-backend', {
  protocol: new TcpProtocol<CommandService>(framed),
  listenAddress: { host: 'localhost', port: 9001 },
});

const framedClient = new AsyncClient('framed-client', {
  protocol: new TcpProtocol<CommandService>(framed),
  targetAddress: { host: 'localhost', port: 9001 },
});

const ping = testCase('ping with a length field', (test) => {
  const tcp = test.use(framedClient);
  const mock = test.use(framedServer);

  tcp.connect();
  tcp.sendMessage('ping', { seq: 42 });
  mock.onMessage('ping').mockEvent('pong', (message) => ({ seq: message.seq }));
  tcp.waitEvent('pong').assert((event) => event.seq === 42);
});

const pinged = await new TestScenario({ name: 'Length field', components: [framedServer, framedClient] }).run(ping);
if (!pinged.passed) process.exitCode = 1;
```
