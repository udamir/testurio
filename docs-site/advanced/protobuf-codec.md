# Protobuf Codec

`@testurio/codec-protobuf` sends and receives the payloads of a `Publisher` and a `Subscriber` as Protocol Buffers. The topic chooses the message type.

```bash
npm install @testurio/codec-protobuf --save-dev
```

```typescript
import { Publisher, Subscriber, testCase } from 'testurio';
import { KafkaAdapter } from '@testurio/adapter-kafka';
import { ProtobufCodec } from '@testurio/codec-protobuf';

interface Topics {
  'orders.v1': { orderId: string; amount: number };
  'events.user.created': { userId: string };
}

const codec = new ProtobufCodec({
  proto: './events.proto',
  bindings: [
    { match: 'orders.v1', type: 'pkg.OrderEvent' },
    { match: /^events\.user\..+/, type: 'pkg.UserEvent' },
    { match: (topic) => topic.startsWith('audit.'), type: 'pkg.AuditEvent' },
  ],
});

const adapter = new KafkaAdapter({ brokers: ['localhost:9092'] });
const publisher = new Publisher<Topics>('pub', { adapter, codec });
const subscriber = new Subscriber<Topics>('sub', { adapter, codec });

const tc = testCase('order as protobuf', (test) => {
  test.use(publisher).publish('orders.v1', { orderId: 'ORD-1', amount: 5 });
  test.use(subscriber).waitMessage('orders.v1').assert((message) => message.payload.amount === 5);
});
```

## Bindings

A binding has a `match` and the full name of a message `type`. `match` is

- a text, for exactly this topic,
- a `RegExp`,
- or a function that gets the topic and returns a boolean.

The first binding that matches counts, so put special ones before general ones. The topic is always the real one of the message, not the pattern of a subscription. A topic without a binding fails with `ERR_ENCODE` or `ERR_DECODE`, and the text lists the bindings.

## Typed Bindings

`defineBindings()` lets TypeScript compare the bindings with your types:

```typescript
import { defineBindings } from '@testurio/codec-protobuf';

/** Types by the names in the .proto files */
type Messages = {
  'pkg.OrderEvent': { orderId: string; amount: number };
  'pkg.UserEvent': { userId: string };
};

const bindings = defineBindings<Topics, Messages>()([
  { match: 'orders.v1', type: 'pkg.OrderEvent' },
  { match: /^events\.user\..+/, type: 'pkg.UserEvent' },
]);

const typedCodec = new ProtobufCodec({ proto: './events.proto', bindings });
```

It finds names that are not in `Messages`, and for a `match` with a text also types that do not fit the topic. It does not read the `.proto` files.

## Options

| Option | Default | Description |
|---|---|---|
| `proto` | required | Path of a `.proto` file, or a list of paths |
| `bindings` | required | Topics and their message types |
| `includePaths` | — | Folders for the imports of the files, as `protoc -I` |
| `keepCase` | `false` | Keep the names of the fields (`order_id`) instead of `orderId`, for sending and receiving |
| `decodeOptions` | `{ defaults: true, longs: String, enums: String }` | `IConversionOptions` of `protobufjs` for received messages. Fields of the type `bytes` are a `Uint8Array` |

Imports are searched next to the file, then in `includePaths`. Files of `google/protobuf` are built in.

A wrong binding, an unknown type or a file that cannot be read throws `ERR_CODEC_BINDING` in the constructor.

## RabbitMQ and Redis

The topic is the routing key of RabbitMQ and the channel of Redis.

On a fanout or headers exchange many programs leave the routing key empty. Bind one type to every topic then:

```typescript
const fanoutCodec = new ProtobufCodec({
  proto: './events.proto',
  bindings: [{ match: () => true, type: 'pkg.OrderEvent' }],
});
```

A dead letter has the routing key that the broker used last, in most cases the name of the queue. It needs a binding of its own.

With `envelope: true` of [Redis](/api/adapter-redis#keys-and-headers) the type of a binding has to describe the whole envelope:

```protobuf
message RedisEnvelope {
  OrderEvent payload = 1;
  string key = 2;
  map<string, string> headers = 3;
  double timestamp = 4;
}
```

## Limits

- `ProtobufCodec` is for message queues. WebSocket and TCP have no topic: write a [codec of your own](/advanced/custom-codec) for one message type. gRPC reads `.proto` files itself.
- All topics of a `Publisher` or `Subscriber` use its codec. For topics with JSON use a second component.
- The key `false` of a `map<bool, ...>` is sent as `true`.
