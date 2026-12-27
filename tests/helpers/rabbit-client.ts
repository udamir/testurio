/**
 * Another program at the RabbitMQ broker: amqplib without testurio.
 */

import amqplib, { type Channel, type ChannelModel, type GetMessage, type Options } from "amqplib";
import { expect } from "vitest";
import { getRabbitMQConfig } from "../containers";

/** A name that nobody else uses. Its type keeps the prefix, for topics whose payload is known. */
export const uniq = <P extends string>(prefix: P): `${P}-${string}` =>
	`${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

export type QueueName = `queue-${string}`;

export class RabbitClient {
	private constructor(
		private readonly connection: ChannelModel,
		readonly channel: Channel
	) {}

	static async connect(): Promise<RabbitClient> {
		const connection = await amqplib.connect(getRabbitMQConfig().amqpUrl);
		return new RabbitClient(connection, await connection.createChannel());
	}

	async close(): Promise<void> {
		await this.channel.close();
		await this.connection.close();
	}

	/** A queue of the system. RabbitMQ 4.4 refuses one that is neither durable nor exclusive. */
	async queue(options: Options.AssertQueue = {}): Promise<QueueName> {
		const queue = uniq("queue");
		await this.channel.assertQueue(queue, { durable: true, exclusive: false, ...options });
		return queue;
	}

	/** Two queues: what the first one rejects or lets expire arrives in the second one */
	async queueWithDeadLetters(): Promise<{ queue: QueueName; dead: QueueName }> {
		const dead = await this.queue();
		const queue = await this.queue({ deadLetterExchange: "", deadLetterRoutingKey: dead });
		return { queue, dead };
	}

	/** A queue that gets everything of an exchange that a key is for */
	async bind(exchange: string, type: string, key = ""): Promise<QueueName> {
		await this.channel.assertExchange(exchange, type, { durable: true });
		const queue = await this.queue();
		await this.channel.bindQueue(queue, exchange, key);
		return queue;
	}

	async count(queue: string): Promise<number> {
		return (await this.channel.checkQueue(queue)).messageCount;
	}

	/** The next message, for which it waits */
	async take(queue: string): Promise<GetMessage> {
		let message: GetMessage | false = false;
		await expect
			.poll(async () => {
				message = await this.channel.get(queue, { noAck: true });
				return message !== false;
			})
			.toBe(true);
		if (!message) throw new Error(`no message in ${queue}`);
		return message;
	}

	/** The payloads of all messages that are there now */
	async drain(queue: string): Promise<unknown[]> {
		const payloads: unknown[] = [];
		for (;;) {
			const message = await this.channel.get(queue, { noAck: true });
			if (!message) return payloads;
			payloads.push(JSON.parse(message.content.toString()));
		}
	}
}
