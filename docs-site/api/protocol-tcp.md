# @testurio/protocol-tcp

TCP for `AsyncClient` and `AsyncServer`, with text or binary messages.

```bash
npm install @testurio/protocol-tcp --save-dev
```

## TcpProtocol

```typescript
import { AsyncClient, AsyncServer, testCase } from 'testurio';
import { TcpProtocol } from '@testurio/protocol-tcp';

interface OrderService {
  clientMessages: {
    newOrder: { price: number };
  };
  serverMessages: {
    confirmed: { orderId: string };
  };
}

const client = new AsyncClient('tcp', {
  protocol: new TcpProtocol<OrderService>(),
  targetAddress: { host: 'localhost', port: 9000 },
});

const server = new AsyncServer('tcp-mock', {
  protocol: new TcpProtocol<OrderService>(),
  listenAddress: { host: 'localhost', port: 9000 },
});
```

By default a message is one line of JSON: `{ "type": "newOrder", "payload": { "price": 1.5 } }`.

### Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `schema` | `AsyncSchemaInput` | — | Zod schemas for runtime validation |
| `codec` | `Codec` | `JsonCodec` | Message serialization codec |
| `delimiter` | `string` | `"\n"` | End of a message. Not together with `lengthFieldLength` |
| `lengthFieldLength` | `0 \| 1 \| 2 \| 4 \| 8` | `0` | Size in bytes of a length field before each message. A binary codec needs one |
| `maxLength` | `number` | `0` | Longest message in bytes, `0` for no limit |
| `timeout` | `number` | `5000` | Limit in ms for opening a connection with its TLS handshake, `0` for none |
| `tls` | `boolean` | `false` | TLS for clients without a `tls` option of their own |
| `serverName` | `string` | — | Name for which the certificate of the server must be valid, instead of the host |
| `insecureSkipVerify` | `boolean` | `false` | Accept every certificate of a server (testing only) |

An option that is unknown, wrong or contradicts another one throws `ERR_INVALID_OPTION` in the constructor.

### Binary Codecs

For binary protocols, set `lengthFieldLength` to enable length-prefixed framing:

```typescript
import type { Codec } from 'testurio';
import { decode, encode } from 'msgpackr';

const msgpackCodec: Codec<Uint8Array> = {
  name: 'msgpack',
  wireFormat: 'binary',
  encode: (data) => encode(data),
  decode: (wire) => decode(typeof wire === 'string' ? Buffer.from(wire) : wire),
};

const binary = new TcpProtocol<OrderService>({
  codec: msgpackCodec,
  lengthFieldLength: 4,  // 4-byte length prefix, on both sides
});
```

Without a length field a delimiter could be part of the bytes, so a binary codec without `lengthFieldLength` is refused. The codec must not write a length of its own.

### Message Size

A message longer than `maxLength`, or longer than the length field can express, fails with `ERR_FRAME_TOO_LARGE`. When it is sent, the connection stays open. When it is received, the connection ends.

A connection that ends in the middle of a message fails with `ERR_FRAME_INCOMPLETE`. Empty lines between messages are ignored.

### TLS

```typescript
import { readFileSync } from 'node:fs';

const secureServer = new AsyncServer('secure-mock', {
  protocol: new TcpProtocol<OrderService>(),
  listenAddress: { host: 'localhost', port: 9000 },
  tls: { cert: readFileSync('server.crt', 'utf8'), key: readFileSync('server.key', 'utf8') },
});

const secureClient = new AsyncClient('secure', {
  protocol: new TcpProtocol<OrderService>(),
  targetAddress: { host: 'localhost', port: 9000 },
  tls: { ca: readFileSync('ca.crt', 'utf8') },
});
```

The certificate of the server is always verified. For a certificate that nobody has signed, pass it as `tls.ca`, or set `tls.insecureSkipVerify: true`. `connect()` succeeds after the TLS handshake.

A server with `tls.ca` asks its clients for a certificate, but also accepts those without one. The context of the connection tells which one a client has.

### Connection Context

Matchers of `onConnection()` and `waitConnection()` get a `TcpConnectionContext`:

| Field | Type | Description |
|-------|------|-------------|
| `remoteAddress` | `string` | IP address of the client |
| `remotePort` | `number` | Port of the client |
| `certificate` | `PeerCertificate` | Certificate of the client, when `tls.ca` of the server trusts it |

```typescript
import type { TcpConnectionContext } from '@testurio/protocol-tcp';

const byCertificate = testCase('billing connects', (test) => {
  test.use(secureServer).waitConnection('billing', {
    matcher: (context) => (context as TcpConnectionContext).certificate?.subject.CN === 'billing',
  });
});
```

### End of a Connection

TCP tells no reason: `code` and `message` of a disconnect hook are not set. A connection that breaks fails the test case, unless a disconnect hook expects it.
