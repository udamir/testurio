/**
 * The RabbitMQ adapter with a channel that is not connected to anything.
 */

import { EventEmitter } from "node:events";
import { RabbitMQAdapter, RabbitMQSubscriberAdapter } from "@testurio/adapter-rabbitmq";
import type { ChannelModel, ConsumeMessage } from "amqplib";
import { defaultJsonCodec, UsageError } from "testurio";
import { describe, expect, it } from "vitest";

class FakeChannel extends EventEmitter {
	readonly log: string[] = [];
	isClosed = false;
	private deliver?: (message: ConsumeMessage | null) => void;

	async prefetch() {}
	async assertExchange() {}
	async assertQueue() {}
	async bindQueue() {}
	async consume(_queue: string, onMessage: (message: ConsumeMessage | null) => void) {
		this.deliver = onMessage;
		return { consumerTag: "c" };
	}

	send(deliveryTag: number, content = "{}"): void {
		const fields = { deliveryTag, routingKey: "orders", exchange: "e", consumerTag: "c", redelivered: false };
		this.deliver?.({ fields, properties: { headers: {} }, content: Buffer.from(content) } as unknown as ConsumeMessage);
	}

	ack({ fields }: ConsumeMessage): void {
		this.settle(`ack ${fields.deliveryTag}`);
	}

	nack({ fields }: ConsumeMessage, _allUpTo: boolean, requeue: boolean): void {
		this.settle(`nack ${fields.deliveryTag} requeue ${requeue}`);
	}

	private settle(entry: string): void {
		if (this.isClosed) throw new Error("Channel closed");
		this.log.push(entry);
	}

	/** Ended by the broker, by a lost connection or by close() */
	end(): void {
		this.isClosed = true;
		this.emit("close");
	}

	async close(): Promise<void> {
		this.log.push("close");
		this.end();
	}
}

async function createSubscriber(autoAck: boolean) {
	const channel = new FakeChannel();
	const connection = { createChannel: async () => channel } as unknown as ChannelModel;
	const subscriber = new RabbitMQSubscriberAdapter(connection, defaultJsonCodec, "e", "topic", true, 1, autoAck);
	await subscriber.connect();
	await subscriber.subscribe("orders");
	return { channel, subscriber };
}

/** Everything that is ready to run has run */
const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("Options of RabbitMQAdapter", () => {
	const url = "amqp://localhost";
	const WRONG: Array<[string, unknown, string[]]> = [
		["no options", undefined, ["options"]],
		["url missing", {}, ['"url"', "amqp://"]],
		["url without a protocol", { url: "localhost" }, ['"url"', "amqp://"]],
		["url of something else", { url: "http://user:s3cret-url@localhost" }, ['"url"', "amqp://"]],
		["a url that cannot be read", { url: "user:s3cret/url@localhost:1" }, ['"url"', "amqp://"]],
		["an unknown exchangeType", { url, exchange: "e", exchangeType: "foo" }, ['"exchangeType"', "topic", '"foo"']],
		["a negative prefetch", { url, prefetch: -1 }, ['"prefetch"', "-1"]],
		["exchangeType without exchange", { url, exchangeType: "topic" }, ['"exchange"', "exchangeType"]],
		["an unknown option", { url, topics: ["a"] }, ['"topics"']],
	];

	it.each(WRONG)("T-USE-40: %s is refused", (_, config, parts) => {
		const call = () => new RabbitMQAdapter(config as never);
		expect(call).toThrow(UsageError);
		expect(call).toThrow(expect.objectContaining({ code: "ERR_INVALID_OPTION" }));
		for (const part of ["RabbitMQAdapter", ...parts]) expect(call).toThrow(part);
		expect(call).not.toThrow("s3cret");
	});
});

describe("Acknowledgement of RabbitMQ messages", () => {
	it("T-MQ-13: comes after the promise of the handler", async () => {
		const { channel, subscriber } = await createSubscriber(false);
		const ends: Array<(isAccepted: boolean) => void> = [];
		subscriber.onMessage(() => new Promise<boolean>((resolve) => ends.push(resolve)));

		channel.send(1);
		channel.send(2);
		await settled();
		expect(channel.log).toEqual([]);

		ends[1](false);
		await settled();
		ends[0](true);
		await settled();
		expect(channel.log).toEqual(["nack 2 requeue false", "ack 1"]);
	});

	it("T-MQ-13: a message that cannot be read or whose handler throws is rejected", async () => {
		const { channel, subscriber } = await createSubscriber(false);
		const errors: Error[] = [];
		subscriber.onError((error) => errors.push(error));
		subscriber.onMessage(() => {
			throw new Error("handler");
		});
		channel.send(1, "{");
		channel.send(2);
		await settled();
		expect(channel.log).toEqual(["nack 1 requeue false", "nack 2 requeue false"]);
		expect(errors).toHaveLength(2);
	});

	it("T-MQ-13: a channel that has closed before does not throw", async () => {
		const { channel, subscriber } = await createSubscriber(false);
		const errors: Error[] = [];
		subscriber.onError((error) => errors.push(error));
		subscriber.onMessage(async () => channel.end());
		channel.send(1);
		await settled();
		expect(channel.log).toEqual([]);
		expect(errors).toEqual([]);
	});

	it("T-MQ-13: close() waits for a message that is being handled, and takes no new one", async () => {
		const { channel, subscriber } = await createSubscriber(false);
		let end = (_: boolean) => {};
		subscriber.onMessage(
			() =>
				new Promise<boolean>((resolve) => {
					end = resolve;
				})
		);
		channel.send(1);
		await settled();
		const closing = subscriber.close();
		channel.send(2);
		end(true);
		await closing;
		expect(channel.log).toEqual(["ack 1", "close"]);
	});

	it("T-MQ-13: with autoAck nothing is sent", async () => {
		const { channel, subscriber } = await createSubscriber(true);
		subscriber.onMessage(() => false);
		channel.send(1);
		await settled();
		expect(channel.log).toEqual([]);
	});
});

describe("The disconnect handler of a RabbitMQ subscriber", () => {
	it("T-MQ-23: is not called for close()", async () => {
		const { subscriber } = await createSubscriber(true);
		let calls = 0;
		subscriber.onDisconnect(() => calls++);
		await subscriber.close();
		await subscriber.close();
		expect(calls).toBe(0);
		expect(subscriber.isConnected).toBe(false);
	});

	it("T-MQ-23: is called once when the connection is lost", async () => {
		const { channel, subscriber } = await createSubscriber(true);
		let calls = 0;
		subscriber.onDisconnect(() => calls++);
		channel.end();
		expect(calls).toBe(1);
		expect(subscriber.isConnected).toBe(false);
		await subscriber.close();
		expect(calls).toBe(1);
	});
});
