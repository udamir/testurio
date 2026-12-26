/**
 * Message Queue Adapter Interfaces
 *
 * Adapters implement these interfaces to provide broker-specific functionality.
 * Topic is delivered separately from message to allow hook matching at component level.
 */

import type { Codec } from "../../codecs";
import type { MQPatterns } from "./mq.patterns.types";

/**
 * Main MQ adapter factory.
 * Creates publisher and subscriber adapters.
 *
 * @template TMessage - Adapter-specific message type (e.g., KafkaMessage, RabbitMessage)
 * @template TOptions - Adapter-specific publish options
 * @template TBatchMessage - Adapter-specific entry of `publishBatch()`: `{ payload, ... }`
 * @template P - Adapter-specific subscribe-time params (e.g., KafkaSubscribeParams).
 */
export interface IMQAdapter<TMessage = unknown, TOptions = unknown, TBatchMessage = unknown, P = unknown> {
	/**
	 * Adapter type identifier (e.g., "kafka", "rabbitmq", "nats"). An adapter in `MQAdapters` declares a
	 * literal, `readonly type = "nats"`.
	 */
	readonly type: string;

	/**
	 * How the adapter reads the names of a subscription. Without it a name is only a name, as with `"none"`.
	 *
	 * Only the compiler reads it: a class declares it and sets no value,
	 * `declare readonly patterns?: "glob"`.
	 */
	readonly patterns?: MQPatterns;

	/**
	 * Create a publisher adapter.
	 *
	 * **Codec contract:** Implementations MUST call
	 * `codec.encode(payload, topic)` on every publish, passing the **concrete**
	 * destination topic as the dispatch key. The key MUST be the broker-side
	 * topic identity (Kafka: topic name; RabbitMQ: routing key; Redis: channel) —
	 * NOT a subscription pattern, glob mask, or wildcard string. Dispatching
	 * codecs (e.g. ProtobufCodec) rely on this invariant to resolve bindings
	 * via exact / RegExp / predicate matchers.
	 *
	 * @param codec - Codec for message serialization
	 */
	createPublisher(codec: Codec): Promise<IMQPublisherAdapter<TOptions, TBatchMessage>>;

	/**
	 * Create a subscriber adapter.
	 *
	 * Adapter-wide subscribe-time defaults live on the concrete adapter's own
	 * config (e.g. `KafkaAdapterConfig.defaultSubscribeParams`) and are read by
	 * the adapter at materialization time. The component never constructs `P`.
	 * Per-call subscribe-level overrides flow through
	 * `IMQSubscriberAdapter.subscribe(topics, params?)`.
	 *
	 * **Codec contract:** Implementations MUST call
	 * `codec.decode(wire, topic)` on every received message, passing the
	 * **concrete** topic the message actually arrived on. Specifically:
	 * - Kafka: `payload.topic` (the broker-resolved concrete topic — KafkaJS
	 *   resolves RegExp subscriptions to concrete topics at delivery).
	 * - RabbitMQ: `msg.fields.routingKey` (NOT one of `subscriptionsFor(routingKey)`,
	 *   NOT any AMQP wildcard like `"orders.*"`).
	 * - Redis Pub/Sub: `channel` (NOT `pattern ?? channel`, NOT any glob mask).
	 *
	 * Codecs are entitled to assume the key is concrete; pattern-aware dispatch
	 * (RegExp, AMQP `*`/`#`, glob) lives in the codec author's matcher, not in
	 * the adapter.
	 *
	 * @param codec - Codec for message deserialization (optional; adapter may default)
	 */
	createSubscriber(codec?: Codec): Promise<IMQSubscriberAdapter<TMessage, P>>;

	/**
	 * Dispose of adapter resources. The scenario calls it at the end of a run.
	 * The adapter must work again after it, because a scenario can run more than once.
	 */
	dispose(): Promise<void>;
}

/** What an adapter knows about a published message */
export interface PublishResult {
	/**
	 * Receivers that got it, for a batch the sum of all its messages. With 0 the test case gets a warning.
	 * Leave it out when the broker does not tell.
	 */
	receivers?: number;
}

/**
 * Publisher adapter.
 * Topic is always string, adapter translates to native field.
 * Options and batch messages are adapter-specific.
 *
 * @template TOptions - Adapter-specific publish options
 * @template TBatchMessage - Adapter-specific entry of `publishBatch()`: `{ payload, ... }`
 */
export interface IMQPublisherAdapter<TOptions = unknown, TBatchMessage = unknown> {
	/**
	 * Whether the publisher is connected to the broker.
	 */
	readonly isConnected: boolean;

	/**
	 * Publish a single message.
	 * Adapter wraps payload in its native format.
	 *
	 * @param topic - Topic name (adapter translates to native field)
	 * @param payload - Message payload
	 * @param options - Adapter-specific options (key, headers, etc.)
	 */
	publish(topic: string, payload: unknown, options?: TOptions): Promise<void> | Promise<PublishResult>;

	/**
	 * Publish multiple messages in a batch.
	 * An entry is `{ payload, ... }` with the options of the adapter: only its payload is the message.
	 *
	 * @param topic - Topic name
	 * @param messages - Adapter-specific entries
	 */
	publishBatch(topic: string, messages: TBatchMessage[]): Promise<void> | Promise<PublishResult>;

	/**
	 * Register handler for errors that belong to no publish call, for example a lost connection.
	 * They fail the test cases that are running.
	 */
	onError?(handler: (error: Error) => void): void;

	/**
	 * Close the publisher and release resources.
	 */
	close(): Promise<void>;
}

/**
 * Subscriber adapter.
 * Topic delivered separately from adapter-specific message.
 *
 * @template TMessage - Adapter-specific message type
 * @template P - Adapter-specific subscribe-time params (e.g. KafkaSubscribeParams).
 *               Defaults to `unknown` so legacy adapters (Rabbit, Redis pubsub)
 *               can declare `IMQSubscriberAdapter<TMessage>` without change.
 */
export interface IMQSubscriberAdapter<TMessage = unknown, P = unknown> {
	/**
	 * Unique identifier for this subscriber instance.
	 */
	readonly id: string;

	/**
	 * Whether the subscriber is connected to the broker.
	 */
	readonly isConnected: boolean;

	/**
	 * Subscribe to a topic OR a batch of topics, AND start delivery if not
	 * already started.
	 *
	 * **Contract:**
	 * - Accepts a single topic string or an array. Adapters MAY batch broker
	 *   calls (Kafka: one `consumer.subscribe({ topics })` + one `consumer.run()`
	 *   for the whole batch when delivery hasn't started yet).
	 * - Idempotent per topic — already-subscribed topics in the input array
	 *   are no-ops. Params from the first EXPLICIT subscribe of a topic are
	 *   honored; later calls' params on the same topic produce a warning when
	 *   they differ (Kafka adapter).
	 * - The first call activates the adapter's delivery loop. Subsequent calls
	 *   do not need to re-activate.
	 * - MUST NOT return until newly-published messages on the subscribed
	 *   topics will be delivered (Kafka: await `GROUP_JOIN` event).
	 * - `isConnected` MUST be true when it has resolved, also after a reconnect
	 *   that was needed for the new topics.
	 *
	 * **`params` semantics**: `Partial<P>` because subscribe-level
	 * params are per-call overrides. Adapter-wide defaults are stored at
	 * construction time from the adapter's own config. Passing `undefined`
	 * means "use stored defaults, no per-topic opinion" (auto-subscribe path);
	 * passing an object means "explicit per-call, record per-topic".
	 *
	 * @param topic - Single topic or array of topics
	 * @param params - Optional per-call subscribe-level overrides
	 */
	subscribe(topic: string | string[], params?: Partial<P>): Promise<void>;

	/**
	 * Unsubscribe from a topic OR a batch.
	 *
	 * **Contract:** Idempotent; soft delete allowed (filter on receive).
	 *
	 * @param topic - Single topic or array of topics
	 */
	unsubscribe(topic: string | string[]): Promise<void>;

	/**
	 * Get currently subscribed topics.
	 */
	getSubscribedTopics(): string[];

	/**
	 * Register handler for incoming messages.
	 *
	 * - `topic`: the real topic of the message, never a pattern.
	 * - `subscriptions`: the names given to `subscribe()` that the message belongs to, or `"all"` when every
	 *   name gets every message. An adapter with patterns passes all of them, a pattern as it was subscribed.
	 *   Empty for a message that still arrives after `unsubscribe()`. Without it: the topic.
	 *   An adapter around another one has to pass on what it gets.
	 *
	 * An adapter that acknowledges messages waits for the promise of the handler, others ignore it. It
	 * resolves when the hooks have run, with `false` when the message is invalid or a hook failed, and
	 * it never rejects. It does not settle a message that was not decoded before `close()`: the broker gives
	 * that one to the next consumer.
	 * A wait step does not hold it up, because it may run only after later messages have arrived.
	 *
	 * @param handler - Function receiving (topic, message, subscriptions)
	 */
	onMessage(
		handler: (topic: string, message: TMessage, subscriptions?: readonly string[] | "all") => Promise<boolean>
	): void;

	/**
	 * Register handler for adapter-level errors.
	 *
	 * The error fails the test case that owns this subscriber.
	 */
	onError(handler: (error: Error) => void): void;

	/**
	 * Register handler for a lost connection. It fails the open waits of the test
	 * case that owns this subscriber.
	 *
	 * **Contract:** Call it only when messages can no longer arrive although the
	 * test expects them. A reconnect that the adapter makes itself, for example
	 * inside `subscribe()`, is no lost connection, and neither is `close()`.
	 * A subscription made before the reconnect MUST survive it.
	 */
	onDisconnect(handler: () => void): void;

	/**
	 * Close the subscriber AND release every resource it owns (broker
	 * connection, dedicated client, queues, etc.).
	 *
	 * It runs once per test case. Nothing else closes what belongs to this subscriber.
	 */
	close(): Promise<void>;
}
