/**
 * The part of the Kafka client that the adapter uses, under the control of a test.
 */

import { EventEmitter } from "node:events";
import type { Consumer, ConsumerRunConfig, Kafka } from "kafkajs";

const EVENTS = {
	GROUP_JOIN: "consumer.group_join",
	FETCH_START: "consumer.fetch_start",
	FETCH: "consumer.fetch",
	CRASH: "consumer.crash",
	CONNECT: "consumer.connect",
	DISCONNECT: "consumer.disconnect",
};

export class FakeConsumer {
	readonly events = EVENTS;
	readonly log: string[] = [];
	private readonly emitter = new EventEmitter();
	private eachMessage?: ConsumerRunConfig["eachMessage"];

	/** @param onRun - What happens when the consumer runs. By default it joins and fetches. */
	constructor(private readonly onRun: (consumer: FakeConsumer) => void = (consumer) => consumer.join()) {}

	on(name: string, listener: (event: { payload: unknown }) => void): () => void {
		this.emitter.on(name, listener);
		return () => this.emitter.off(name, listener);
	}

	emit(name: keyof typeof EVENTS, payload: unknown = {}): void {
		this.emitter.emit(EVENTS[name], { payload });
	}

	listeners(): number {
		return this.emitter.eventNames().reduce((sum, name) => sum + this.emitter.listenerCount(name), 0);
	}

	join(memberAssignment: Record<string, number[]> = {}): void {
		this.emit("GROUP_JOIN", { memberAssignment });
		this.emit("FETCH_START");
	}

	crash(error: Error, restart = false): void {
		this.emit("DISCONNECT");
		this.emit("CRASH", { error, restart });
	}

	async deliver(topic: string, value: unknown, partition = 0): Promise<void> {
		const message = { offset: "0", size: 1, attributes: 0, key: null, value: Buffer.from(JSON.stringify(value)) };
		await this.eachMessage?.({
			topic,
			partition,
			message: { ...message, timestamp: "0" },
			heartbeat: async () => {},
			pause: () => () => {},
		});
	}

	async connect(): Promise<void> {
		this.emit("CONNECT");
	}

	async disconnect(): Promise<void> {
		this.log.push("disconnect");
		this.emit("DISCONNECT");
	}

	/** Set for a broker that refuses it */
	subscribeError?: Error;

	async subscribe({ topics, fromBeginning }: { topics: string[]; fromBeginning: boolean }): Promise<void> {
		if (this.subscribeError) throw this.subscribeError;
		this.log.push(`subscribe ${topics} from ${fromBeginning ? "beginning" : "end"}`);
	}

	seek({ topic, partition, offset }: { topic: string; partition: number; offset: string }): void {
		this.log.push(`seek ${topic}/${partition} to ${offset}`);
	}

	async run({ eachMessage }: ConsumerRunConfig): Promise<void> {
		this.eachMessage = eachMessage;
		this.onRun(this);
	}

	asConsumer(): Consumer {
		return this as unknown as Consumer;
	}
}

export interface FakeBroker {
	/** Offset of the end by topic, each with one partition. The topics that exist. */
	ends?: Record<string, string>;
	committed?: Record<string, string>;
	createTopics?: (topic: string) => Promise<void>;
}

/** Gives the consumers out one after another */
export function fakeKafka(consumers: FakeConsumer[], { ends = {}, committed = {}, createTopics }: FakeBroker = {}) {
	const created: string[] = [];
	const topicEnds = new Map(Object.entries(ends));
	const admin = {
		connect: async () => {},
		disconnect: async () => {},
		listTopics: async () => [...topicEnds.keys()],
		createTopics: async ({ topics }: { topics: Array<{ topic: string }> }) => {
			for (const { topic } of topics) {
				await createTopics?.(topic);
				created.push(topic);
				topicEnds.set(topic, "0");
			}
			return true;
		},
		fetchTopicOffsets: async (topic: string) => {
			const high = topicEnds.get(topic);
			if (high === undefined) throw new Error(`no topic ${topic}`);
			return [{ partition: 0, offset: high, high, low: "0" }];
		},
		fetchOffsets: async ({ topics }: { topics: string[] }) =>
			topics.map((topic) => ({ topic, partitions: [{ partition: 0, offset: committed[topic] ?? "-1" }] })),
	};
	const waiting = [...consumers];
	const kafka = {
		admin: () => admin,
		consumer: () => {
			const next = waiting.shift();
			if (!next) throw new Error("no consumer is left");
			return next;
		},
	} as unknown as Kafka;
	return { kafka, created };
}
