/**
 * Guards and helpers for the metadata of a message, for an adapter that is chosen at run time.
 */

import { getKafkaOffset, getKafkaPartition, isKafkaMetadata, type KafkaMessageMetadata } from "@testurio/adapter-kafka";
import {
	getDeliveryTag,
	getRoutingKey,
	isRabbitMQMetadata,
	isRedelivered,
	type RabbitMQMessageMetadata,
} from "@testurio/adapter-rabbitmq";
import {
	getChannel,
	getPattern,
	isPatternSubscription,
	isRedisPubSubMetadata,
	type RedisPubSubMessageMetadata,
} from "@testurio/adapter-redis";
import { describe, expect, it } from "vitest";

const kafka: KafkaMessageMetadata = { partition: 1, offset: "7", attributes: 0 };
const rabbit: RabbitMQMessageMetadata = {
	consumerTag: "c",
	deliveryTag: 3,
	redelivered: true,
	exchange: "events",
	routingKey: "orders.created",
	subscriptionPattern: "orders.*",
	properties: { headers: {} },
};
const redis: RedisPubSubMessageMetadata = { channel: "orders:1", pattern: "orders:*", isPattern: true };

describe("Metadata of a message", () => {
	it.each([
		["Kafka", isKafkaMetadata, kafka],
		["RabbitMQ", isRabbitMQMetadata, rabbit],
		["Redis", isRedisPubSubMetadata, redis],
	])("the guard of %s knows its own, and nothing else", (_, guard, own) => {
		expect([kafka, rabbit, redis].filter((metadata) => guard(metadata))).toEqual([own]);
		expect([undefined, null, "text", {}].some((metadata) => guard(metadata))).toBe(false);
	});

	it.each([
		undefined,
		null,
		{},
		{ headers: null },
	])("metadata of RabbitMQ with the properties %j is none", (properties) => {
		expect(isRabbitMQMetadata({ ...rabbit, properties })).toBe(false);
	});

	it("the helpers read a field", () => {
		expect([getKafkaPartition(kafka), getKafkaOffset(kafka)]).toEqual([1, "7"]);
		expect([getRoutingKey(rabbit), getDeliveryTag(rabbit), isRedelivered(rabbit)]).toEqual(["orders.created", 3, true]);
		expect([getChannel(redis), getPattern(redis), isPatternSubscription(redis)]).toEqual([
			"orders:1",
			"orders:*",
			true,
		]);
	});
});
