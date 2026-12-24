/**
 * The schema of a topic describes the payload. The same on every broker.
 */

import { KafkaAdapter } from "@testurio/adapter-kafka";
import { RabbitMQAdapter } from "@testurio/adapter-rabbitmq";
import { RedisPubSubAdapter } from "@testurio/adapter-redis";
import {
	type IMQAdapter,
	Publisher,
	type QueueMessage,
	type SchemaLike,
	Subscriber,
	scenario,
	testCase,
} from "testurio";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
	getKafkaConfig,
	getRabbitMQConfig,
	getRedisConfig,
	isKafkaAvailable,
	isRabbitMQAvailable,
	isRedisAvailable,
} from "../containers";
import { errorOf } from "../helpers/clean-end";

const uniq = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

/** The third value tells whether `key` is part of the message. RabbitMQ takes it as the routing key. */
const BROKERS: Array<[string, boolean, boolean, () => IMQAdapter<QueueMessage>]> = [
	[
		"Kafka",
		isKafkaAvailable(),
		true,
		() =>
			new KafkaAdapter({
				brokers: getKafkaConfig().brokers,
				defaultSubscribeParams: { fromBeginning: true },
				testMode: true,
			}),
	],
	[
		"RabbitMQ",
		isRabbitMQAvailable(),
		false,
		() => new RabbitMQAdapter({ url: getRabbitMQConfig().amqpUrl, exchange: uniq("schema"), exchangeType: "topic" }),
	],
	[
		"Redis",
		isRedisAvailable(),
		true,
		() => new RedisPubSubAdapter({ host: getRedisConfig().host, port: getRedisConfig().port }),
	],
];

describe.each(BROKERS)("Schema of a topic on %s", (_, isAvailable, hasKey, createAdapter) => {
	const topic = uniq("orders");
	const schema: Record<string, SchemaLike<{ id: number }>> = { [topic]: z.object({ id: z.number() }) };

	it.skipIf(!isAvailable)("T-MQ-01: valid messages pass with key and headers", async () => {
		const adapter = createAdapter();
		const [publisher, subscriber] = [
			new Publisher("pub", { adapter, schema }),
			new Subscriber("sub", { adapter, schema }),
		];
		const key = hasKey ? "k" : undefined;
		const options = { key, headers: { source: "test" } };
		const seen: unknown[] = [];

		const result = await scenario({ name: "valid", components: [publisher, subscriber] }).run(
			testCase("t", (test) => {
				test.use(publisher).publish(topic, { id: 1 }, options);
				test.use(publisher).publishBatch(topic, [{ payload: { id: 2 }, ...options }]);
				for (let i = 0; i < 2; i++) {
					test
						.use(subscriber)
						.waitMessage(topic)
						.timeout(10_000)
						.validate()
						.assert((message) => seen.push([message.payload, message.key, message.headers?.source]));
				}
			})
		);

		expect(result.passed, errorOf(result)).toBe(true);
		expect(seen).toEqual([
			[{ id: 1 }, key, "test"],
			[{ id: 2 }, key, "test"],
		]);
	});

	it.skipIf(!isAvailable)("T-MQ-01: an invalid message fails the wait before its timeout", async () => {
		const adapter = createAdapter();
		const invalidTopic = uniq("invalid");
		const publisher = new Publisher("pub", { adapter });
		const subscriber = new Subscriber("sub", { adapter, schema: { [invalidTopic]: schema[topic] } });

		const result = await scenario({ name: "invalid", components: [publisher, subscriber] }).run(
			testCase("t", (test) => {
				test.use(publisher).publish(invalidTopic, { id: "text" }, { headers: { source: "test" } });
				test.use(subscriber).waitMessage(invalidTopic).timeout(20_000);
			})
		);

		expect(result.testCases[0].failure, errorOf(result)).toMatchObject({ code: "ERR_VALIDATION", step: 2 });
		expect(result.testCases[0].steps[1].duration).toBeLessThan(10_000);
	});
});
