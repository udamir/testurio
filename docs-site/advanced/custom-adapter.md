# Custom Adapter

An adapter connects a `DataSource` to a database, or a `Publisher` and a `Subscriber` to a message queue. The examples of this page keep their data in memory; your own code calls a driver there.

## DataSource Adapter

`DataSourceAdapter<TClient, TConfig>` gives the client of a driver to `exec()`:

```typescript
import type { DataSourceAdapter, DataSourceAdapterEvents } from 'testurio';

interface MemoryConfig {
  /** Data that is there after the start */
  seed?: Record<string, string>;
}

export class MemoryAdapter implements DataSourceAdapter<Map<string, string>, MemoryConfig> {
  readonly type = 'memory';
  private client?: Map<string, string>;
  private readonly handlers = new Map<string, Set<(data: never) => void>>();

  constructor(readonly config: MemoryConfig = {}) {}

  async init() {
    this.client = new Map(Object.entries(this.config.seed ?? {}));
  }

  async dispose() {
    this.client = undefined;
  }

  getClient() {
    if (!this.client) throw new Error('not connected');
    return this.client;
  }

  isConnected() {
    return this.client !== undefined;
  }

  on<K extends keyof DataSourceAdapterEvents>(event: K, handler: (data: DataSourceAdapterEvents[K]) => void) {
    const handlers = this.handlers.get(event) ?? new Set();
    this.handlers.set(event, handlers.add(handler));
    return () => {
      handlers.delete(handler);
    };
  }
}
```

```typescript
import { DataSource, TestScenario, testCase } from 'testurio';

const store = new DataSource('store', { adapter: new MemoryAdapter({ seed: { 'user:1': 'Alice' } }) });

const storeScenario = new TestScenario({ name: 'Store', components: [store] });

const readUser = testCase('reads a user', (test) => {
  test.use(store)
    .exec('get user 1', async (client) => client.get('user:1'))
    .assert('is Alice', (name) => name === 'Alice');
});
```

- `init()` resolves when the connection works. If it rejects, nothing may stay open.
- `dispose()` closes everything, also after a failed `init()`. `init()` has to work again after it, because a scenario can run more than once.
- `on()` registers handlers for the events `connected`, `disconnected` and `error`. It returns a function that removes the handler. Emit `error` for an error that belongs to no call of the client, such as a lost connection.

## Message Queue Adapter

`IMQAdapter` creates a connection for each publisher, and one for each test case with a subscriber:

```typescript
import { randomUUID } from 'node:crypto';
import type { Codec, IMQAdapter, IMQPublisherAdapter, IMQSubscriberAdapter } from 'testurio';

/** The "broker": receivers by their topic */
type Broker = Map<string, Set<(wire: string | Uint8Array) => void>>;

/** One entry of publishBatch() */
interface MemoryEntry {
  payload: unknown;
}

interface MemoryMessage {
  topic: string;
  payload: unknown;
}

class MemoryPublisher implements IMQPublisherAdapter<undefined, MemoryEntry> {
  readonly isConnected = true;

  constructor(private readonly broker: Broker, private readonly codec: Codec) {}

  async publish(topic: string, payload: unknown) {
    const wire = await this.codec.encode(payload, topic);
    const receivers = this.broker.get(topic) ?? new Set();
    for (const receive of receivers) receive(wire);
    return { receivers: receivers.size };
  }

  async publishBatch(topic: string, messages: MemoryEntry[]) {
    let receivers = 0;
    for (const { payload } of messages) receivers += (await this.publish(topic, payload)).receivers;
    return { receivers };
  }

  async close() {}
}

class MemorySubscriber implements IMQSubscriberAdapter<MemoryMessage> {
  readonly id = randomUUID();
  isConnected = true;
  private readonly topics = new Map<string, (wire: string | Uint8Array) => void>();
  private messageHandler?: (topic: string, message: MemoryMessage) => Promise<boolean>;
  private errorHandler?: (error: Error) => void;

  constructor(private readonly broker: Broker, private readonly codec?: Codec) {}

  async subscribe(topic: string | string[]) {
    for (const name of [topic].flat()) {
      if (this.topics.has(name)) continue;
      const receive = (wire: string | Uint8Array) => void this.receive(name, wire);
      this.topics.set(name, receive);
      this.broker.set(name, (this.broker.get(name) ?? new Set()).add(receive));
    }
  }

  async unsubscribe(topic: string | string[]) {
    for (const name of [topic].flat()) {
      const receive = this.topics.get(name);
      if (receive) this.broker.get(name)?.delete(receive);
      this.topics.delete(name);
    }
  }

  getSubscribedTopics() {
    return [...this.topics.keys()];
  }

  onMessage(handler: (topic: string, message: MemoryMessage) => Promise<boolean>) {
    this.messageHandler = handler;
  }

  onError(handler: (error: Error) => void) {
    this.errorHandler = handler;
  }

  // The memory cannot be disconnected
  onDisconnect() {}

  async close() {
    await this.unsubscribe(this.getSubscribedTopics());
    this.isConnected = false;
  }

  private async receive(topic: string, wire: string | Uint8Array) {
    try {
      const payload = this.codec ? await this.codec.decode(wire, topic) : wire;
      await this.messageHandler?.(topic, { topic, payload });
    } catch (error) {
      this.errorHandler?.(error instanceof Error ? error : new Error(String(error)));
    }
  }
}

/** Tells the compiler which types belong to the adapter */
declare module 'testurio' {
  interface MQAdapters {
    'memory-queue': MemoryQueueAdapter;
  }
}

export class MemoryQueueAdapter implements IMQAdapter<MemoryMessage, undefined, MemoryEntry> {
  readonly type = 'memory-queue';
  private readonly broker: Broker = new Map();

  async createPublisher(codec: Codec) {
    return new MemoryPublisher(this.broker, codec);
  }

  async createSubscriber(codec?: Codec) {
    return new MemorySubscriber(this.broker, codec);
  }

  async dispose() {
    this.broker.clear();
  }
}
```

```typescript
import { Publisher, Subscriber } from 'testurio';

interface OrderTopics {
  'order-created': { orderId: string };
}

const queue = new MemoryQueueAdapter();
const publisher = new Publisher<OrderTopics>('pub', { adapter: queue });
const subscriber = new Subscriber<OrderTopics>('sub', { adapter: queue });

const queueScenario = new TestScenario({ name: 'Orders', components: [publisher, subscriber] });

const orderCreated = testCase('order is published', (test) => {
  test.use(publisher).publish('order-created', { orderId: 'ORD-1' });
  test.use(subscriber).waitMessage('order-created').assert((message) => message.payload.orderId === 'ORD-1');
});
```

### Types

`IMQAdapter` has four type arguments: a received message, the options of `publish()`, an entry of `publishBatch()` and the parameters of `subscribe()`. With the entry in `MQAdapters` every `new Publisher<OrderTopics>(...)` and `new Subscriber<OrderTopics>(...)` with this adapter knows them.

- Put `declare module 'testurio'` into the file of the class. Then every file that imports the adapter knows the types.
- `type` has to be a literal, `readonly type = 'memory-queue'`. With `type: string` the entry is ignored.
- An option that you do not describe does not compile. Use `undefined` when the adapter has none.
- The type of an entry of `publishBatch()` needs the field `payload`. Without it no entry compiles.
- Without an entry topics and payloads are checked, but no option compiles. The error names `AdapterTypeNeeded`. In a single place `new Publisher<OrderTopics, MemoryQueueAdapter>(...)` helps as well.

### Rules for the Publisher

- `publish()` resolves when the broker has the message, and rejects when it does not take it.
- Call `codec.encode(payload, topic)` with the topic, because [codecs may depend on it](/advanced/custom-codec#codecs-that-depend-on-the-topic).
- An entry of `publishBatch()` is `{ payload, ...options }`. Encode its `payload`, not the entry.
- Return `{ receivers }` if the broker tells how many got the message. With `0` the test case gets a warning.
- `onError(handler)` is optional and for errors that belong to no call of `publish()`, for example a lost connection.

### Rules for the Subscriber

- `subscribe()` resolves only when every message that is published from now on will arrive. Then `isConnected` is `true`.
- `subscribe()` for a topic that is subscribed already does nothing.
- Decode with the real topic of the message, not with a pattern.
- Call the handler of `onMessage()` with the real topic and the message. An [adapter with patterns](#adapters-with-patterns) adds a third argument.
- The handler returns a promise. It resolves with `false` when the message is invalid or a hook failed. An adapter that acknowledges messages waits for it. It does not settle a message that was not decoded before `close()`, so that the next consumer gets it.
- The handler of `onError()` fails the test case. The one of `onDisconnect()` is for a lost connection, not for `close()` or a reconnect of your own.
- `close()` runs at the end of each test case and releases everything that belongs to this subscriber.

`dispose()` runs at the end of a run. The adapter has to work again after it.

The second argument of `subscribe()` has the parameters that a test gives to `subscribe(topic, params)`. Their type is the fourth type argument of `IMQAdapter`. Default parameters belong in the options of your adapter.

### Adapters with Patterns

When a name can be a pattern, such as `orders.*`, the handler needs a third argument: the subscribed names that the message came for. Pass all of them, each one as it was given to `subscribe()`:

```typescript
type Handler = Parameters<IMQSubscriberAdapter<MemoryMessage>['onMessage']>[0];

/** In this example `orders.*` stands for everything that begins with `orders.` */
const matches = (name: string, topic: string) =>
  name.endsWith('*') ? topic.startsWith(name.slice(0, -1)) : name === topic;

async function deliver(handler: Handler, subscribed: string[], topic: string, payload: unknown) {
  const subscriptions = subscribed.filter((name) => matches(name, topic));
  if (subscriptions.length > 0) await handler(topic, { topic, payload }, subscriptions);
}
```

- Call the handler once for each message, not once for each pattern.
- Pass `'all'` when every subscribed name gets every message, as with a fanout exchange.
- Without the third argument the message belongs only to the name that is equal to its topic.

Tell the compiler how the names are read. The field has no value, only a type:

```typescript
abstract class PatternQueueAdapter {
  declare readonly patterns?: 'glob';
}
```

| Value | Meaning |
|---|---|
| `'none'` | A name is only a name. The default |
| `'amqp'` | `*` for one word, `#` for any number of words, with dots between them |
| `'glob'` | `*` for any text, `?` for one character, `[ab]` for one of several |
| `'all'` | Every name gets every message |

### An Adapter Around Another One

To log or change messages, extend a shipped adapter:

```typescript
import { RabbitMQAdapter } from '@testurio/adapter-rabbitmq';

export class LoggedRabbitMQAdapter extends RabbitMQAdapter<'topic'> {
  override async createSubscriber(codec: Codec) {
    const subscriber = await super.createSubscriber(codec);
    const onMessage = subscriber.onMessage.bind(subscriber);

    subscriber.onMessage = (handler) =>
      onMessage((topic, message, subscriptions) => {
        console.log(topic, message.payload);
        return handler(topic, message, subscriptions);
      });
    return subscriber;
  }
}
```

::: warning
Pass on all three arguments, and return the promise of the handler. Without `subscriptions` the hooks for patterns get nothing. The compiler does not find this. The test case fails with `argument "subscriptions" must be the names whose subscription ... came for`.
:::

## Package

Name it `testurio-adapter-*` and let the user install `testurio`:

```json
{
  "peerDependencies": {
    "testurio": "^0.10.0 || ^0.11.0"
  }
}
```
