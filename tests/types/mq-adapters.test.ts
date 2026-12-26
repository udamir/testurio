/**
 * What each adapter gives to the types of its messages, its config, its subclasses, and adapters that are
 * chosen at run time. Own adapters in `MQAdapters` are in mq-registry/.
 */

import {
	getKafkaOffset,
	getKafkaPartition,
	isKafkaMetadata,
	KafkaAdapter,
	type KafkaAdapterConfig,
	type KafkaMessage,
	type KafkaMessageMetadata,
} from "@testurio/adapter-kafka";
import {
	getDeliveryTag,
	getRoutingKey,
	isRabbitMQMetadata,
	RabbitMQAdapter,
	type RabbitMQAdapterConfig,
	type RabbitMQMessageMetadata,
	type RabbitMQMode,
	type RabbitMQTopicConfig,
} from "@testurio/adapter-rabbitmq";
import {
	getPattern,
	isRedisPubSubMetadata,
	RedisPubSubAdapter,
	type RedisPubSubAdapterConfig,
	type RedisPubSubMessageMetadata,
	type RedisPubSubSettings,
} from "@testurio/adapter-redis";
import { ProtobufCodec } from "@testurio/codec-protobuf";
import {
	type Codec,
	type IMQAdapter,
	type IMQPublisherAdapter,
	type IMQSubscriberAdapter,
	JsonCodec,
	Publisher,
	type PublishOptions,
	type QueueMessage,
	Subscriber,
	type SubscriberStepBuilder,
	type TestCaseBuilder,
} from "testurio";
import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";

interface Topics {
	users: { name: string } | null;
	"a.b": { n: number };
}

const url = "amqp://localhost";
const host = "localhost";
const brokers = ["localhost:9092"];
const kafka = new KafkaAdapter({ brokers });
const queues = new RabbitMQAdapter({ url });
const topic = new RabbitMQAdapter({ url, exchange: "events" });
const fanout = new RabbitMQAdapter({ url, exchange: "events", exchangeType: "fanout" });
const redis = new RedisPubSubAdapter({ host });
const envelope = new RedisPubSubAdapter({ host, envelope: true });
const isOther: boolean = Math.random() > 1;

/** Never called: only its types count */
function declareSteps(declare: (test: TestCaseBuilder) => void): void {
	expectTypeOf(declare).toBeFunction();
}

describe("Messages", () => {
	it("T-21: Kafka", () => {
		const subscriber = new Subscriber<Topics>("sub", { adapter: kafka });
		declareSteps((test) => {
			const hook = test.use(subscriber).onMessage("users");
			hook.assert((message) => {
				expectTypeOf(message.metadata).toEqualTypeOf<KafkaMessageMetadata>();
				expectTypeOf(message.timestamp).toEqualTypeOf<number>();
				expectTypeOf(message.key).toEqualTypeOf<string | undefined>();
				expectTypeOf(message.headers).toEqualTypeOf<Record<string, string> | undefined>();
				expectTypeOf(getKafkaPartition(message.metadata)).toEqualTypeOf<number>();
				expectTypeOf(getKafkaOffset(message.metadata)).toEqualTypeOf<string>();
			});
			// @ts-expect-error a wrong name
			hook.assert(({ metadata }) => metadata.partitions);
			// @ts-expect-error the message instead of its metadata
			hook.assert((message) => getKafkaPartition(message));
			// @ts-expect-error a function of RabbitMQ
			hook.assert((message) => getRoutingKey(message.metadata));
			// @ts-expect-error a field of RabbitMQ
			hook.assert(({ metadata }) => metadata.properties.replyTo);
		});
	});

	it("N7: the guards take metadata, not the message", () => {
		declareSteps((test) => {
			const hook = test.use(new Subscriber<Topics>("sub", { adapter: kafka })).onMessage("users");
			const check = (message: QueueMessage) => {
				if (isKafkaMetadata(message.metadata)) expectTypeOf(message.metadata.partition).toEqualTypeOf<number>();
				if (isRabbitMQMetadata(message.metadata)) return message.metadata.redelivered;
				return isRedisPubSubMetadata(message.metadata) && message.metadata.isPattern;
			};
			hook.assert(check);
			const either = (metadata: KafkaMessageMetadata | RabbitMQMessageMetadata) =>
				isKafkaMetadata(metadata) ? metadata.offset : metadata.routingKey;
			const list = (metadata: unknown[]): KafkaMessageMetadata[] => metadata.filter(isKafkaMetadata);

			// @ts-expect-error a message
			hook.assert((message) => isKafkaMetadata(message));
			// @ts-expect-error a message
			hook.assert((message: QueueMessage) => isRabbitMQMetadata(message));
			// @ts-expect-error a message
			hook.assert((message: QueueMessage) => isRedisPubSubMetadata(message));
			return [either, list];
		});
	});

	it("T-21: RabbitMQ with properties, headers and x-death", () => {
		const subscriber = new Subscriber<Topics>("sub", { adapter: queues });
		declareSteps((test) => {
			const hook = test.use(subscriber).onMessage("users");
			hook.assert(({ metadata, headers, timestamp }) => {
				expectTypeOf(metadata).toEqualTypeOf<RabbitMQMessageMetadata>();
				expectTypeOf(timestamp).toEqualTypeOf<number | undefined>();
				expectTypeOf(metadata.properties.replyTo).toEqualTypeOf<string | undefined>();
				expectTypeOf(getDeliveryTag(metadata)).toEqualTypeOf<number>();
				const [death] = metadata.properties.headers["x-death"] ?? [];
				expectTypeOf(death.count).toEqualTypeOf<number>();
				expectTypeOf(death.time.value).toEqualTypeOf<number>();
				return metadata.properties.headers["x-tries"] === 3 && headers?.["x-tries"] === "3";
			});
			// @ts-expect-error a list
			hook.assert(({ metadata }) => metadata.properties.headers["x-death"]?.count === 1);
			// @ts-expect-error a wrong name
			hook.assert(({ metadata }) => metadata.properties.headers["x-death"]?.[0].counts === 1);
			// @ts-expect-error a header of the sender may be anything that AMQP has
			hook.assert(({ metadata }) => metadata.properties.headers["x-tries"] > 3);
			// @ts-expect-error a field of Kafka
			hook.assert(({ metadata }) => metadata.partition);
		});
	});

	it("T-21: Redis has key, headers and a time only with envelope: true", () => {
		const plain = new Subscriber<Topics>("sub", { adapter: redis });
		const full = new Subscriber<Topics>("sub", { adapter: envelope });
		declareSteps((test) => {
			test
				.use(plain)
				.onMessage("users")
				.assert((message) => {
					expectTypeOf<keyof typeof message>().toEqualTypeOf<"topic" | "payload" | "metadata">();
					expectTypeOf(message.metadata).toEqualTypeOf<RedisPubSubMessageMetadata>();
					expectTypeOf(getPattern(message.metadata)).toEqualTypeOf<string | undefined>();
				});
			test
				.use(full)
				.onMessage("users")
				.assert((message) => {
					expectTypeOf(message.key).toEqualTypeOf<string | undefined>();
					expectTypeOf(message.timestamp).toEqualTypeOf<number>();
					expectTypeOf(message.metadata).toEqualTypeOf<RedisPubSubMessageMetadata>();
				});
			const steps = test.use(plain);
			// @ts-expect-error needs envelope: true
			steps.onMessage("users").assert(({ key }) => key);
			// @ts-expect-error needs envelope: true
			steps.onMessage("users").assert(({ headers }) => headers);
		});
	});

	it("T-21: request and reply without a check or a cast", () => {
		const requests = new Subscriber<Topics>("requests", { adapter: queues });
		const replies = new Publisher<Topics>("replies", { adapter: queues });
		declareSteps((test) => {
			let request = { replyTo: "", correlationId: "" };
			test
				.use(requests)
				.waitMessage("users")
				.assert(({ metadata: { properties } }) => {
					request = { replyTo: properties.replyTo ?? "", correlationId: properties.correlationId ?? "" };
					return request.replyTo !== "";
				});
			test.use(replies).publish("a.b", { n: 1 }, () => ({
				routingKey: request.replyTo,
				correlationId: request.correlationId,
			}));
		});
	});
});

describe("Codecs", () => {
	it("T-21: decode() gives unknown, encode() takes everything, and an own codec needs no cast", () => {
		const text: Codec<string> = {
			name: "text",
			wireFormat: "text",
			encode: (data) => String(data),
			decode: (wire) => ({ text: String(wire) }),
		};
		const json: Codec = {
			name: "json",
			wireFormat: "text",
			encode: (data) => JSON.stringify(data),
			decode: async (wire) => JSON.parse(String(wire)),
		};
		expectTypeOf(text.decode("a")).toEqualTypeOf<unknown>();
		expectTypeOf(new JsonCodec().decode("1")).toEqualTypeOf<unknown>();
		expectTypeOf<ReturnType<ProtobufCodec["decode"]>>().toEqualTypeOf<unknown>();
		expectTypeOf(json.encode).parameter(0).toEqualTypeOf<unknown>();
		expectTypeOf(ProtobufCodec.prototype.encode).parameter(0).toEqualTypeOf<unknown>();
		declareSteps(() => {
			new Publisher("pub", { adapter: kafka, codec: json });
			new Subscriber("sub", { adapter: redis, codec: text });
			// @ts-expect-error the bytes of another program have no type
			const user: { name: string } = text.decode("a");
			// @ts-expect-error the caller cannot choose the type
			json.decode<{ name: string }>("a");
			return user;
		});
	});
});

describe("Configs", () => {
	it("T-21: right and wrong configs", () => {
		declareSteps(() => {
			new RabbitMQAdapter({ url: "amqps://h", socketOptions: { ca: ["pem"], servername: "h", timeout: 1000 } });
			new RedisPubSubAdapter({ redisOptions: { path: "/run/redis.sock" } });
			new RedisPubSubAdapter({ redisOptions: { sentinels: [{ host: "h", port: 1 }], name: "m" }, envelope: true });
			new RedisPubSubAdapter({ host: process.env.REDIS ?? "localhost", password: "p" });

			// @ts-expect-error no address
			new RedisPubSubAdapter({});
			// @ts-expect-error a port is no address
			new RedisPubSubAdapter({ port: 1 });
			// @ts-expect-error a wrong name
			new RedisPubSubAdapter({ host, envelop: true });
			// @ts-expect-error a type without an exchange
			new RabbitMQAdapter({ url, exchangeType: "fanout" });
			// @ts-expect-error a wrong type of the exchange
			new RabbitMQAdapter({ url, exchange: "e", exchangeType: "topics" });
			// @ts-expect-error a wrong name of TLS
			new RabbitMQAdapter({ url: "amqps://h", socketOptions: { cas: ["pem"] } });
			// @ts-expect-error another mode than the type argument
			new RabbitMQAdapter<"topic">({ url, exchange: "e", exchangeType: "fanout" });
			// @ts-expect-error no brokers
			new KafkaAdapter({});
		});
	});

	it("T3: a type argument of Redis needs its option in the config", () => {
		const create = <E extends boolean>(envelope: E) => new RedisPubSubAdapter({ host, envelope });
		expectTypeOf(create<true>).returns.toEqualTypeOf<RedisPubSubAdapter<true, false>>();
		declareSteps(() => {
			new RedisPubSubAdapter<true>({ host, envelope: true });
			new RedisPubSubAdapter<true, true>({ redisOptions: { path: "/s" }, envelope: true, usePatterns: true });
			new RedisPubSubAdapter<false, false>({ host });
			// @ts-expect-error without an envelope there are no keys
			new RedisPubSubAdapter<true>({ host });
			// @ts-expect-error perhaps without an envelope
			new RedisPubSubAdapter<true>({ host, envelope: isOther });
			// @ts-expect-error without usePatterns a name is only a name
			new RedisPubSubAdapter<false, true>({ host });
			// @ts-expect-error without usePatterns a name is only a name
			new RedisPubSubAdapter<true, true>({ host, envelope: true });
		});
	});

	it("T5: configs that are known at run time", () => {
		interface ShopConfig extends RabbitMQAdapterConfig {
			team: string;
		}
		interface ShopRedisConfig extends RedisPubSubAdapterConfig {
			team: string;
		}
		interface ShopTopicConfig extends RabbitMQTopicConfig {
			team: string;
		}
		interface ShopEnvelopeConfig extends RedisPubSubSettings<true, false> {
			host: string;
			envelope: true;
		}
		class Shop extends RabbitMQAdapter {
			constructor(config: ShopConfig) {
				super({ prefetch: 5, ...config });
			}
		}
		const exchange: string | undefined = isOther ? "events" : undefined;
		const fromEnvironment = new RabbitMQAdapter({ url, exchange });
		const create = (config: Partial<RabbitMQAdapterConfig> = {}) => new RabbitMQAdapter({ url, ...config });
		const createRedis = (config: Partial<RedisPubSubAdapterConfig> = {}) => new RedisPubSubAdapter({ host, ...config });
		const createShop = (config: ShopTopicConfig) => new RabbitMQAdapter(config);
		const createEnvelope = (config: ShopEnvelopeConfig) => new RedisPubSubAdapter(config);
		expectTypeOf(fromEnvironment).toEqualTypeOf<RabbitMQAdapter<"queue" | "topic">>();
		expectTypeOf(create()).toEqualTypeOf<RabbitMQAdapter>();
		expectTypeOf(createRedis()).toEqualTypeOf<RedisPubSubAdapter<boolean, boolean>>();
		expectTypeOf(createShop).returns.toEqualTypeOf<RabbitMQAdapter<"topic">>();
		expectTypeOf(createEnvelope).returns.toEqualTypeOf<RedisPubSubAdapter<true, false>>();
		declareSteps((test) => {
			create({ exchange: "events", exchangeType: "direct" });
			createRedis({ usePatterns: true });
			(config: ShopRedisConfig) => new RedisPubSubAdapter(config);
			new Shop({ url, exchange: "events", team: "a" });
			const pub = test.use(new Publisher<Topics>("pub", { adapter: fromEnvironment }));
			pub.publish("users", null, { correlationId: "1" });
			const sub = test.use(new Subscriber<Topics>("sub", { adapter: fromEnvironment }));
			sub.onMessage("a.b").assert(({ payload, metadata }) => payload.n === 1 && metadata.redelivered);

			// @ts-expect-error a pattern, and perhaps there is no exchange
			sub.onMessage("a.*");
			// @ts-expect-error a type without an exchange
			new RabbitMQAdapter({ url, exchangeType: "topic" });
			// @ts-expect-error a wrong name next to the exchange
			new RabbitMQAdapter({ url, exchange, prefetc: 1 });
			// @ts-expect-error a wrong type of the exchange
			new RabbitMQAdapter({ url, exchange, exchangeType: "topics" });
			// @ts-expect-error a topic exchange has a name
			new RabbitMQAdapter<"topic">({ url, exchange });
			// @ts-expect-error a wrong name
			create({ exchang: "events" });
			// @ts-expect-error a wrong name
			createRedis({ envelop: true });
			// @ts-expect-error a wrong value
			new Shop({ url, exchange: 1, team: "a" });
		});
	});

	it("T4: a variable of the type RabbitMQAdapter", () => {
		let rabbit: RabbitMQAdapter = queues;
		rabbit = isOther ? topic : rabbit;
		let patterns: RabbitMQAdapter<"topic"> = topic;
		patterns = isOther ? topic : patterns;
		declareSteps((test) => {
			const pub = test.use(new Publisher<Topics>("pub", { adapter: rabbit }));
			pub.publish("users", null, { correlationId: "1", headers: { n: 1 } });
			pub.publishBatch("a.b", [{ payload: { n: 1 }, priority: 1 }]);
			const sub = test.use(new Subscriber<Topics>("sub", { adapter: rabbit }));
			sub.onMessage("a.b").assert(({ metadata, headers, payload }) => {
				expectTypeOf(metadata).toEqualTypeOf<RabbitMQMessageMetadata>();
				expectTypeOf(headers).toEqualTypeOf<Record<string, string> | undefined>();
				// It may be a fanout exchange
				expectTypeOf(payload).toEqualTypeOf<Topics[keyof Topics]>();
			});
			test.use(new Subscriber<Topics>("sub", { adapter: patterns })).onMessage("a.*");

			// @ts-expect-error an option of Kafka
			pub.publish("users", null, { partition: 1 });
			// @ts-expect-error a field of Kafka
			sub.onMessage("a.b").assert(({ metadata }) => metadata.partition);
			// @ts-expect-error a pattern needs RabbitMQAdapter<"topic">
			sub.onMessage("a.*");
			// @ts-expect-error without a type argument it has no patterns
			const redisAdapter: RedisPubSubAdapter = new RedisPubSubAdapter({ host, usePatterns: true });
			// @ts-expect-error without a type argument it has no envelope
			const redisEnvelope: RedisPubSubAdapter = new RedisPubSubAdapter({ host, envelope: true });
			return [redisAdapter, redisEnvelope];
		});
	});

	it("T-21: the config decides about the type of the adapter", () => {
		expectTypeOf(queues).toEqualTypeOf<RabbitMQAdapter<"queue">>();
		expectTypeOf(topic).toEqualTypeOf<RabbitMQAdapter<"topic">>();
		expectTypeOf(fanout).toEqualTypeOf<RabbitMQAdapter<"fanout">>();
		expectTypeOf(redis).toEqualTypeOf<RedisPubSubAdapter<false, false>>();
		expectTypeOf(envelope).toEqualTypeOf<RedisPubSubAdapter<true, false>>();
		// Each fits a variable with its own type, and one without a type argument
		const direct = new RabbitMQAdapter({ url, exchange: "events", exchangeType: "direct" });
		const typed: Publisher<Topics, RabbitMQAdapter<"direct">> = new Publisher<Topics>("pub", { adapter: direct });
		const typedQueue: Publisher<Topics, RabbitMQAdapter<"queue">> = new Publisher<Topics>("pub", { adapter: queues });
		const typedFanout: Subscriber<Topics, RabbitMQAdapter<"fanout">> = new Subscriber<Topics>("sub", {
			adapter: fanout,
		});
		const adapters: RabbitMQAdapter[] = [queues, topic, fanout, direct];
		expect([typed, typedQueue, typedFanout, adapters]).toHaveLength(4);
	});
});

describe("Subclasses", () => {
	class ShopKafka extends KafkaAdapter {
		constructor(config: Partial<KafkaAdapterConfig> = {}) {
			super({ brokers, ...config });
		}
	}
	class ShopRabbit extends RabbitMQAdapter<"topic"> {
		constructor() {
			super({ url, exchange: "events" });
		}
		override async dispose() {
			await super.dispose();
		}
	}
	class AnyRabbit extends RabbitMQAdapter {}
	class GenericRabbit<M extends RabbitMQMode> extends RabbitMQAdapter<M> {
		constructor(readonly shop: RabbitMQAdapterConfig<M>) {
			super(shop);
		}
	}
	class ShopRedis extends RedisPubSubAdapter<true, true> {
		constructor() {
			super({ host, envelope: true, usePatterns: true });
		}
	}
	class ShopPublisher extends Publisher<Topics, KafkaAdapter> {
		constructor() {
			super("pub", { adapter: kafka });
		}
	}
	class ShopSubscriber extends Subscriber<Topics, KafkaAdapter> {
		constructor() {
			super("sub", { adapter: kafka });
		}
	}

	it("T-21: of the adapters", () => {
		declareSteps((test) => {
			test.use(new Publisher<Topics>("pub", { adapter: new ShopKafka() })).publish("users", null, { partition: 1 });
			test
				.use(new Subscriber<Topics>("sub", { adapter: new ShopKafka() }))
				.onMessage("users")
				.assert((message) => {
					expectTypeOf(message.metadata.partition).toEqualTypeOf<number>();
				});
			const rabbit = test.use(new Subscriber<Topics>("sub", { adapter: new ShopRabbit() }));
			rabbit.onMessage("a.*").assert(({ payload }) => expectTypeOf(payload).toEqualTypeOf<{ n: number }>());
			const shopRedis = test.use(new Subscriber<Topics>("sub", { adapter: new ShopRedis() }));
			shopRedis.onMessage("a.*").assert(({ key }) => expectTypeOf(key).toEqualTypeOf<string | undefined>());

			// Its mode is not known, so it may be a fanout exchange
			const any = test.use(new Subscriber<Topics, AnyRabbit>("sub", { adapter: new AnyRabbit({ url }) }));
			any.onMessage("users").assert(({ payload, metadata }) => {
				expectTypeOf(payload).toEqualTypeOf<Topics[keyof Topics]>();
				expectTypeOf(metadata.redelivered).toEqualTypeOf<boolean>();
			});
			// @ts-expect-error a pattern on Kafka
			test.use(new Subscriber<Topics>("sub", { adapter: new ShopKafka() })).onMessage("a.*");
			// @ts-expect-error an option of RabbitMQ
			test.use(new Publisher<Topics>("pub", { adapter: new ShopKafka() })).publish("users", null, { routingKey: "" });
			// @ts-expect-error the payload of one topic
			any.onMessage("a.b").assert(({ payload }) => payload.n);
			// @ts-expect-error a pattern needs a topic exchange
			any.onMessage("a.*");
		});
		const adapters: IMQAdapter[] = [new ShopRabbit(), new GenericRabbit<"queue">({ url }), new ShopRedis()];
		expect(adapters.map((adapter) => adapter.constructor.name)).toEqual(["ShopRabbit", "GenericRabbit", "ShopRedis"]);
		expect(topic.constructor.name).toBe("RabbitMQAdapter");
		expect(new ShopRabbit()).toBeInstanceOf(RabbitMQAdapter);
	});

	it("T-21: of an adapter with a config that is not the one of its type", () => {
		declareSteps(() => {
			class Fanout extends RabbitMQAdapter<"fanout"> {
				constructor() {
					// @ts-expect-error the exchange has the type topic
					super({ url, exchange: "e" });
				}
			}
			class Patterns extends RedisPubSubAdapter {
				constructor() {
					// @ts-expect-error the type says no patterns
					super({ host, usePatterns: true });
				}
			}
			class NoExchange extends RabbitMQAdapter<"fanout"> {
				constructor() {
					// @ts-expect-error a type without an exchange
					super({ url, exchangeType: "fanout" });
				}
			}
			class NoEnvelope extends RedisPubSubAdapter<true> {
				constructor() {
					// @ts-expect-error T3: the type says that there is an envelope
					super({ host });
				}
			}
			return [Fanout, Patterns, NoExchange, NoEnvelope];
		});
	});

	it("T-21: of Publisher and Subscriber", () => {
		declareSteps((test) => {
			test.use(new ShopPublisher()).publish("users", null, { partition: 1 });
			test
				.use(new ShopSubscriber())
				.onMessage("users")
				.assert(({ metadata }) => metadata.partition === 1);
			// @ts-expect-error an option of RabbitMQ
			test.use(new ShopPublisher()).publish("users", null, { routingKey: "" });
			// @ts-expect-error the adapter is needed as the second type argument
			class NoAdapter extends Publisher<Topics> {}
			return NoAdapter;
		});
		const publisher = new ShopPublisher();
		expect(publisher).toBeInstanceOf(Publisher);
		expect(publisher.constructor.name).toBe("ShopPublisher");
		expect(new Publisher("pub", { adapter: kafka }).constructor.name).toBe("Publisher");
		expect(new Subscriber("sub", { adapter: kafka }).constructor.name).toBe("Subscriber");
	});
});

describe("Adapters chosen at run time", () => {
	const either = isOther ? kafka : topic;
	const schema = { "a.b": z.object({ n: z.number() }) };

	it("T-22: with the type of the adapter only what all have", () => {
		const publisher = new Publisher<Topics, typeof either>("pub", { adapter: either });
		const subscriber = new Subscriber<Topics, typeof either>("sub", { adapter: either });
		const inferred = new Publisher("pub", { adapter: either, schema });
		declareSteps((test) => {
			const pub = test.use(publisher);
			const sub = test.use(subscriber);
			pub.publish("users", null, { key: "1", headers: { a: "b" } });
			pub.publishBatch("users", [{ payload: null, key: "1" }]);
			test.use(inferred).publish("a.b", { n: 1 }, { key: "1" });
			sub
				.onMessage("users")
				.assert(({ metadata }) => ("partition" in metadata ? metadata.offset === "1" : metadata.redelivered));

			// @ts-expect-error an option of Kafka
			pub.publish("users", null, { partition: 1 });
			// @ts-expect-error an option of Kafka, without a type argument
			test.use(inferred).publish("a.b", { n: 1 }, { partition: 1 });
			// @ts-expect-error an option of RabbitMQ in a function
			pub.publish("users", null, () => ({ routingKey: "1" }));
			// @ts-expect-error a number as a header, which Kafka does not take
			pub.publish("users", null, { headers: { a: 1 } });
			// @ts-expect-error an option of Kafka
			pub.publishBatch("users", [{ payload: null, partition: 1 }]);
			// @ts-expect-error a wrong payload
			pub.publishBatch("users", [{ payload: { name: 1 } }]);
			// @ts-expect-error a pattern of RabbitMQ
			sub.onMessage("a.*");
			// @ts-expect-error a field of Kafka
			sub.onMessage("users").assert(({ metadata }) => metadata.partition);
		});
	});

	it("T-22: without it topics and payloads", () => {
		const publisher = new Publisher<Topics>("pub", { adapter: either });
		const subscriber = new Subscriber<Topics>("sub", { adapter: either });
		declareSteps((test) => {
			test.use(publisher).publish("a.b", { n: 1 });
			test.use(publisher).publishBatch("a.b", [{ payload: { n: 1 } }]);
			test
				.use(subscriber)
				.onMessage("a.b")
				.assert(({ payload }) => expectTypeOf(payload).toEqualTypeOf<{ n: number }>());
			// @ts-expect-error the type of the adapter is needed
			test.use(publisher).publish("a.b", { n: 1 }, { key: "1" });
			const sub = test.use(subscriber);
			// @ts-expect-error the type of the adapter is needed
			sub.onMessage("a.b").assert(({ metadata }) => metadata);
			// @ts-expect-error a wrong payload
			test.use(publisher).publish("a.b", { n: "1" });
		});
	});

	it("T-22: a topic and a fanout exchange, and adapters that read names alike", () => {
		const exchange = isOther ? topic : fanout;
		const names = isOther ? queues : redis;
		declareSteps((test) => {
			const known = test.use(new Subscriber<Topics, typeof exchange>("sub", { adapter: exchange }));
			known.onMessage("a.b").assert(({ payload }) => expectTypeOf(payload).toEqualTypeOf<Topics[keyof Topics]>());
			const unknown = test.use(new Subscriber<Topics>("sub", { adapter: exchange }));
			unknown.onMessage("a.b").assert(({ payload }) => expectTypeOf(payload).toEqualTypeOf<Topics[keyof Topics]>());
			const same = test.use(new Subscriber<Topics, typeof names>("sub", { adapter: names }));
			same.onMessage("a.b").assert(({ payload }) => expectTypeOf(payload).toEqualTypeOf<{ n: number }>());
			// @ts-expect-error a pattern
			known.onMessage("a.*");
			// @ts-expect-error a pattern
			same.onMessage("a.*");
			// @ts-expect-error Redis has no key
			test.use(new Publisher<Topics, typeof names>("pub", { adapter: names })).publish("users", null, { key: "1" });
		});
	});

	it("T-22: options of the config that are known at run time", () => {
		const adapter = new RedisPubSubAdapter({ host, envelope: isOther, usePatterns: isOther });
		const publisher = new Publisher<Topics, typeof adapter>("pub", { adapter });
		const subscriber = new Subscriber<Topics, typeof adapter>("sub", { adapter });
		declareSteps((test) => {
			test.use(publisher).publish("users", null);
			test
				.use(subscriber)
				.onMessage("users")
				.assert(({ metadata }) => metadata.channel === "users");
			// @ts-expect-error perhaps without an envelope
			test.use(publisher).publish("users", null, { key: "1" });
			const sub = test.use(subscriber);
			// @ts-expect-error perhaps without an envelope
			sub.onMessage("users").assert(({ key }) => key);
			// @ts-expect-error perhaps without patterns
			test.use(subscriber).onMessage("a.*");
			// @ts-expect-error perhaps without an envelope, and the type is not given
			test.use(new Publisher<Topics>("pub", { adapter })).publish("users", null, { key: "1" });
		});
	});

	it("T-22: a variable of the type IMQAdapter", () => {
		type Full = IMQAdapter<QueueMessage, PublishOptions, { payload: unknown } & PublishOptions>;
		const any: IMQAdapter = kafka;
		const queue: IMQAdapter<QueueMessage> = kafka;
		const full: Full = topic;
		declareSteps((test) => {
			const pub = test.use(new Publisher<Topics>("pub", { adapter: any }));
			const known = test.use(new Publisher<Topics, Full>("pub", { adapter: full }));
			pub.publish("users", null);
			known.publish("users", null, { key: "1" });
			test
				.use(new Subscriber<Topics>("sub", { adapter: queue }))
				.onMessage("users")
				.assert(({ payload }) => {
					// It may be a fanout exchange
					expectTypeOf(payload).toEqualTypeOf<Topics[keyof Topics]>();
				});
			// @ts-expect-error the options are not known
			pub.publish("users", null, { key: "1" });
			// @ts-expect-error the options are not known, without topics
			test.use(new Publisher("pub", { adapter: any })).publish("a", 1, { what: 1 });
			// @ts-expect-error a wrong payload
			pub.publish("users", { name: 1 });
			// @ts-expect-error an entry without a payload
			pub.publishBatch("users", [{ value: 1 }]);
			// @ts-expect-error an option of Kafka
			known.publish("users", null, { partition: 1 });
			// @ts-expect-error messages without a topic and a payload
			new Subscriber<Topics>("sub", { adapter: any });
		});
	});

	it("T-22: annotations", () => {
		const publisher = new Publisher<Topics>("pub", { adapter: kafka });
		const subscriber = new Subscriber<Topics>("sub", { adapter: kafka });
		const annotated: Publisher<Topics> = publisher;
		const exact: Publisher<Topics, KafkaAdapter> = publisher;
		const fewer: Publisher<Pick<Topics, "users">> = publisher;
		const helper = (steps: SubscriberStepBuilder<Topics>) => steps.waitMessage("users");
		declareSteps((test) => {
			helper(test.use(subscriber)).assert(({ payload }) => payload?.name === "a");
			test.use(annotated).publish("users", null);
			test.use(exact).publish("users", null, { partition: 1 });
			test.use(fewer).publish("users", null);
			// @ts-expect-error the annotation has no adapter
			test.use(annotated).publish("users", null, { key: "1" });
			// @ts-expect-error another broker
			const other: Publisher<Topics, RabbitMQAdapter> = publisher;
			// @ts-expect-error another broker
			const otherSubscriber: Subscriber<Topics, RabbitMQAdapter> = subscriber;
			// @ts-expect-error other topics
			const topics: Publisher<{ other: number }> = publisher;
			// @ts-expect-error other topics
			const topicsSubscriber: Subscriber<{ other: number }> = subscriber;
			// @ts-expect-error another payload
			const payloads: Publisher<{ users: number }> = publisher;
			return [other, otherSubscriber, topics, topicsSubscriber, payloads];
		});
	});

	it("T-22: an own adapter that is not in MQAdapters", () => {
		interface MemoryMessage {
			topic: string;
			payload: unknown;
			attempt: number;
		}
		interface MemoryOptions {
			delay?: number;
		}
		type MemoryEntry = MemoryOptions & { payload: unknown };
		class MemoryAdapter implements IMQAdapter<MemoryMessage, MemoryOptions, MemoryEntry> {
			readonly type = "memory";
			createPublisher(): Promise<IMQPublisherAdapter<MemoryOptions, MemoryEntry>> {
				throw new Error("types only");
			}
			createSubscriber(): Promise<IMQSubscriberAdapter<MemoryMessage>> {
				throw new Error("types only");
			}
			async dispose() {}
		}
		const adapter = new MemoryAdapter();
		declareSteps((test) => {
			const typed = test.use(new Publisher<Topics, MemoryAdapter>("pub", { adapter }));
			typed.publish("users", null, { delay: 1 });
			typed.publishBatch("users", [{ payload: null, delay: 1 }]);
			test.use(new Publisher("pub", { adapter, schema })).publish("a.b", { n: 1 }, { delay: 1 });
			test
				.use(new Subscriber<Topics, MemoryAdapter>("sub", { adapter }))
				.onMessage("users")
				.assert((message) => {
					expectTypeOf(message.attempt).toEqualTypeOf<number>();
					expectTypeOf(message.payload).toEqualTypeOf<{ name: string } | null>();
				});
			const unknown = test.use(new Publisher<Topics>("pub", { adapter }));
			unknown.publish("users", null);
			// @ts-expect-error the options are not known
			unknown.publish("users", null, { delay: 1 });
			// @ts-expect-error a wrong option
			typed.publish("users", null, { delays: 1 });
			const unknownSub = test.use(new Subscriber<Topics>("sub", { adapter }));
			// @ts-expect-error a field that is not known
			unknownSub.onMessage("users").assert(({ attempt }) => attempt);
			// @ts-expect-error a pattern of an adapter that declares none
			test.use(new Subscriber<Topics, MemoryAdapter>("sub", { adapter })).onMessage("a.*");
		});
	});

	it("N9: an own adapter whose entries of a batch have no payload", () => {
		interface Entry {
			value: unknown;
			delay?: number;
		}
		class ValueAdapter implements IMQAdapter<QueueMessage, { delay?: number }, Entry> {
			readonly type = "value";
			createPublisher(): Promise<IMQPublisherAdapter<{ delay?: number }, Entry>> {
				throw new Error("types only");
			}
			createSubscriber(): Promise<IMQSubscriberAdapter<QueueMessage>> {
				throw new Error("types only");
			}
			async dispose() {}
		}
		declareSteps((test) => {
			const pub = test.use(new Publisher<Topics, ValueAdapter>("pub", { adapter: new ValueAdapter() }));
			pub.publish("a.b", { n: 1 }, { delay: 1 });
			// @ts-expect-error the payload is not checked
			pub.publishBatch("a.b", [{ value: { n: "1" } }]);
			// @ts-expect-error the adapter does not know a payload
			pub.publishBatch("a.b", [{ payload: { n: 1 } }]);
		});
	});

	it("T-22: a message with a payload type", () => {
		expectTypeOf<KafkaMessage<{ n: number }>["payload"]>().toEqualTypeOf<{ n: number }>();
		expectTypeOf<KafkaMessage["metadata"]>().toEqualTypeOf<KafkaMessageMetadata>();
	});
});
