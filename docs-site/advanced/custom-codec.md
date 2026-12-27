# Custom Codecs

A codec turns messages into text or bytes and back. WebSocket, TCP and the message queues use `JsonCodec` unless you give them another one.

<!-- snippet
import { Publisher, Subscriber } from 'testurio';
import { KafkaAdapter } from '@testurio/adapter-kafka';

interface MyService {
  clientMessages: { ping: { seq: number } };
  serverMessages: { pong: { seq: number } };
}
-->

## JSON with Other Types

`JsonCodec` takes the `replacer` and `reviver` of `JSON`:

```typescript
import { JsonCodec } from 'testurio';

const withDates = new JsonCodec({
  reviver: (_key, value) =>
    typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) ? new Date(value) : value,
});
```

## Your Own Codec

```typescript
import type { Codec } from 'testurio';
import { decode, encode } from 'msgpackr';

export const msgpackCodec: Codec<Uint8Array> = {
  name: 'msgpack',
  wireFormat: 'binary',
  encode: (data) => encode(data),
  decode: (wire) => decode(typeof wire === 'string' ? Buffer.from(wire) : wire),
};
```

| Member | Description |
|---|---|
| `name` | Name for error messages |
| `wireFormat` | `'text'` for strings, `'binary'` for bytes |
| `encode(data, key?)` | Returns a string or a `Uint8Array`, or a promise of one |
| `decode(wire, key?)` | Returns the data, or a promise of them. It has to accept strings and bytes |

An error that a codec throws fails the test case with `ERR_ENCODE` or `ERR_DECODE` and the name of the codec.

One codec object may be used by several components at the same time, so it should keep no state.

`encode()` takes and `decode()` returns `unknown`, because the bytes may come from another program. When you call a codec yourself, check the result, for example with a schema:

```typescript
import { z } from 'zod';

const orderSchema = z.object({ orderId: z.string() });

const wire = await msgpackCodec.encode({ orderId: 'ORD-1' });
const order = orderSchema.parse(await msgpackCodec.decode(wire));
```

## Using a Codec

```typescript
import { TcpProtocol } from '@testurio/protocol-tcp';
import { WebSocketProtocol } from '@testurio/protocol-ws';

const ws = new WebSocketProtocol<MyService>({ codec: msgpackCodec });

// TCP needs a length field for a binary codec, on both sides
const tcp = new TcpProtocol<MyService>({ codec: msgpackCodec, lengthFieldLength: 4 });

const kafka = new KafkaAdapter({ brokers: ['localhost:9092'] });
const publisher = new Publisher('pub', { adapter: kafka, codec: msgpackCodec });
const subscriber = new Subscriber('sub', { adapter: kafka, codec: msgpackCodec });
```

- For WebSocket and TCP the data are the whole message: `{ type, payload, traceId? }`. What `decode()` returns must have a `type` that is a string, otherwise the test case fails with `ERR_MESSAGE_ENVELOPE`.
- For message queues the data are the payload. With `envelope: true` of [Redis](/api/adapter-redis#keys-and-headers) they are `{ payload, key?, headers?, timestamp }`.
- The payload `null` on Kafka is a tombstone. It is sent and received without the codec.
- A codec for TCP does not write the length of a message itself.

## A Protocol with Another Message Form

If your messages have another form, change it in the codec. This one is for lines such as `PING 1`:

```typescript
interface Envelope {
  type: string;
  payload: { value: string };
}

const lineCodec: Codec<string> = {
  name: 'line',
  wireFormat: 'text',
  encode: (data) => {
    const { type, payload } = data as Envelope;
    return `${type} ${payload.value}`;
  },
  decode: (wire) => {
    const text = typeof wire === 'string' ? wire : Buffer.from(wire).toString();
    const [type, ...rest] = text.split(' ');
    return { type, payload: { value: rest.join(' ') } };
  },
};

const lines = new TcpProtocol({ codec: lineCodec, delimiter: '\r\n' });
```

## Codecs That Depend on the Topic

Message queues pass the topic as `key`: the topic of Kafka, the routing key of RabbitMQ, the channel of Redis. It is always the real topic of the message, never a pattern. The routing key can be empty on a fanout or headers exchange. A codec can choose a format with it. WebSocket and TCP pass no key.

For Protocol Buffers use [`ProtobufCodec`](/advanced/protobuf-codec), which chooses the message type by the topic.

The key of a Kafka message (`publish(topic, data, { key })`) is something else and does not reach the codec.
