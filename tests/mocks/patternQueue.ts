/**
 * A queue in memory whose names may be patterns. It delivers as the brokers do.
 */

import type { IMQAdapter, IMQPublisherAdapter, IMQSubscriberAdapter, QueueMessage } from "testurio";

export type Delivers =
	/** RabbitMQ, topic exchange: one message with all names that match. `*` is one word, `#` any number of them. */
	| "topic"
	/** RabbitMQ, fanout exchange: every message for every name */
	| "fanout"
	/** Redis: a message for each pattern that matches */
	| "redis"
	/** An adapter of 0.9: the handler gets two arguments, and a name matches only itself */
	| "0.9"
	/** An adapter of 0.9 around one with patterns: it passes on two arguments */
	| "wrapper";

type Handler = Parameters<IMQSubscriberAdapter<QueueMessage>["onMessage"]>[0];

interface Receiver {
	names: Set<string>;
	handler?: Handler;
}

function matches(name: string, topic: string): boolean {
	const words = name.split(".").map((word) => (word === "#" ? "(?:\\.[^.]+)*" : `\\.${word === "*" ? "[^.]+" : word}`));
	return new RegExp(`^${words.join("")}$`).test(`.${topic}`);
}

export class PatternQueue implements IMQAdapter<QueueMessage, undefined, { payload: unknown }> {
	readonly type = "pattern-queue";
	/** What the handler has answered to each message */
	readonly answers: boolean[] = [];
	private readonly receivers = new Set<Receiver>();

	constructor(private readonly delivers: Delivers) {}

	/** Another program sends, also what a Publisher does not, such as an empty topic */
	async send(topic: string, payload: unknown): Promise<void> {
		for (const { names, handler } of this.receivers) {
			for (const subscriptions of this.deliveriesFor(topic, [...names])) {
				await this.deliver(handler, topic, payload, subscriptions);
			}
		}
	}

	/** A message that the broker had sent before unsubscribe() reached it */
	async sendLate(topic: string, payload: unknown): Promise<void> {
		for (const { handler } of this.receivers) await this.deliver(handler, topic, payload, []);
	}

	private deliveriesFor(topic: string, names: string[]): (string[] | "all" | undefined)[] {
		if (this.delivers === "fanout") return names.length > 0 ? ["all"] : [];
		if (this.delivers === "0.9") return names.includes(topic) ? [undefined] : [];
		const found = names.filter((name) => matches(name, topic));
		if (this.delivers === "wrapper") return found.length > 0 ? [undefined] : [];
		if (this.delivers === "redis") return found.map((name) => [name]);
		return found.length > 0 ? [found] : [];
	}

	private async deliver(
		handler: Handler | undefined,
		topic: string,
		payload: unknown,
		subscriptions: string[] | "all" | undefined
	): Promise<void> {
		const message = { topic, payload };
		if (!handler) return;
		this.answers.push(await (subscriptions ? handler(topic, message, subscriptions) : handler(topic, message)));
	}

	async createPublisher(): Promise<IMQPublisherAdapter<undefined, { payload: unknown }>> {
		return {
			isConnected: true,
			publish: (topic, payload) => this.send(topic, payload),
			publishBatch: async (topic, entries) => {
				for (const { payload } of entries) await this.send(topic, payload);
			},
			close: async () => {},
		};
	}

	async createSubscriber(): Promise<IMQSubscriberAdapter<QueueMessage>> {
		const receiver: Receiver = { names: new Set() };
		this.receivers.add(receiver);
		return {
			id: "memory",
			isConnected: true,
			subscribe: async (topic) => {
				for (const name of [topic].flat()) receiver.names.add(name);
			},
			unsubscribe: async (topic) => {
				for (const name of [topic].flat()) receiver.names.delete(name);
			},
			getSubscribedTopics: () => [...receiver.names],
			onMessage: (handler) => {
				receiver.handler = handler;
			},
			onError: () => {},
			onDisconnect: () => {},
			close: async () => {
				this.receivers.delete(receiver);
			},
		};
	}

	async dispose(): Promise<void> {}
}
