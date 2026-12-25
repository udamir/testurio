# @testurio/protocol-tcp

TCP protocol adapter for [Testurio](https://github.com/udamir/testurio) - supports custom protocol implementations.

## Installation

```bash
npm install @testurio/protocol-tcp
```

## Usage

```typescript
import { TestScenario, testCase, AsyncClient, AsyncServer } from 'testurio';
import { TcpProtocol } from '@testurio/protocol-tcp';

interface TcpMessages {
  clientMessages: {
    request: { id: number; data: string };
  };
  serverMessages: {
    response: { id: number; result: string };
  };
}

const tcpClient = new AsyncClient('client', {
  protocol: new TcpProtocol<TcpMessages>(),
  targetAddress: { host: 'localhost', port: 5000 },
});

const tcpServer = new AsyncServer('server', {
  protocol: new TcpProtocol<TcpMessages>(),
  listenAddress: { host: 'localhost', port: 5000 },
});

const scenario = new TestScenario({
  name: 'TCP Protocol Test',
  components: [tcpServer, tcpClient],
});

const tc = testCase('Request-Response', (test) => {
  const client = test.use(tcpClient);
  const server = test.use(tcpServer);

  client.connect();
  client.sendMessage('request', { id: 1, data: 'hello' });

  server.onMessage('request').mockEvent('response', (payload) => ({
    id: payload.id,
    result: 'processed',
  }));

  client.waitEvent('response').assert((payload) => payload.result === 'processed');
});
```

## Custom Codecs

For binary protocols, use length-prefixed framing:

```typescript
import type { Codec } from 'testurio';
import { decode, encode } from 'msgpackr';

const msgpackCodec: Codec<Uint8Array> = {
  name: 'msgpack',
  wireFormat: 'binary',
  encode: (data) => encode(data),
  decode: (wire) => decode(typeof wire === 'string' ? Buffer.from(wire) : wire),
};

const tcpProtocol = new TcpProtocol({
  codec: msgpackCodec,
  lengthFieldLength: 4, // Required for binary codecs, on both sides
});
```

## TLS

The certificate of the server is verified. Pass its authority as `tls.ca` of the client:

```typescript
import { readFileSync } from 'node:fs';

const secureClient = new AsyncClient('client', {
  protocol: new TcpProtocol<TcpMessages>(),
  targetAddress: { host: 'localhost', port: 5000 },
  tls: { ca: readFileSync('ca.crt', 'utf8') }, // or { insecureSkipVerify: true }
});
```

## License

MIT
