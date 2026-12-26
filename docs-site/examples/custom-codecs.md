# Custom Codec Examples

WebSocket, TCP and the message queues use JSON unless you pass a codec. See [Custom Codecs](/advanced/custom-codec) for the interface.

## MessagePack

```bash
npm install msgpackr
```

```typescript
import { AsyncClient, AsyncServer, type Codec } from 'testurio';
import { WebSocketProtocol } from '@testurio/protocol-ws';
import { decode, encode } from 'msgpackr';

const msgpackCodec: Codec<Uint8Array> = {
  name: 'msgpack',
  wireFormat: 'binary',
  encode: (data) => encode(data),
  decode: (wire) => decode(typeof wire === 'string' ? Buffer.from(wire) : wire),
};

interface ChatService {
  clientMessages: { join: { room: string } };
  serverMessages: { joined: { room: string } };
}

const server = new AsyncServer('ws-backend', {
  protocol: new WebSocketProtocol<ChatService>({ codec: msgpackCodec }),
  listenAddress: { host: 'localhost', port: 8080 },
});

const client = new AsyncClient('ws-client', {
  protocol: new WebSocketProtocol<ChatService>({ codec: msgpackCodec }),
  targetAddress: { host: 'localhost', port: 8080 },
});
```

## A Binary Codec over TCP

TCP needs a length field to tell binary messages apart. The protocol writes and reads it, the codec does not:

```typescript
import { TcpProtocol } from '@testurio/protocol-tcp';

const tcp = new TcpProtocol<ChatService>({ codec: msgpackCodec, lengthFieldLength: 4 });
```

## Protocol Buffers over Kafka

`ProtobufCodec` chooses the message type by the topic:

```typescript
import { Publisher, Subscriber } from 'testurio';
import { KafkaAdapter } from '@testurio/adapter-kafka';
import { ProtobufCodec } from '@testurio/codec-protobuf';

interface Topics {
  'orders.v1': { orderId: string; amount: number };
  'users.v1': { userId: string };
}

const codec = new ProtobufCodec({
  proto: './events.proto',
  bindings: [
    { match: 'orders.v1', type: 'shop.OrderEvent' },
    { match: /^users\./, type: 'shop.UserEvent' },
  ],
});

const adapter = new KafkaAdapter({ brokers: ['localhost:9092'] });

const publisher = new Publisher<Topics>('pub', { adapter, codec });
const subscriber = new Subscriber<Topics>('sub', { adapter, codec });
```

The same works with `RabbitMQAdapter` and `RedisPubSubAdapter`. For Avro see [Message Queues](/examples/message-queues#avro-with-a-schema-registry). See also [ProtobufCodec](/advanced/protobuf-codec).

## Dates in JSON

```typescript
import { JsonCodec } from 'testurio';

const jsonWithDates = new JsonCodec({
  reviver: (key, value) => (key.endsWith('At') && typeof value === 'string' ? new Date(value) : value),
});
```
