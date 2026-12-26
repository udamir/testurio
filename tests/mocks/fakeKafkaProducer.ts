/**
 * The producer of kafkajs with one broker, as kafkajs 2.2 does it: a request has all partitions, the broker answers
 * for each of them, and one that refuses its messages makes the whole call fail.
 */

import type { Message, PartitionerArgs, PartitionMetadata, Producer, ProducerRecord } from "kafkajs";
import { type Codec, defaultJsonCodec } from "testurio";
import { PartitionPlanner } from "../../packages/adapter-kafka/src/kafka.partitioner";
import { KafkaPublisherAdapter } from "../../packages/adapter-kafka/src/kafka.publisher.adapter";

interface FakeKafkaProducerOptions {
	/** A partitioner of the user */
	choose?: (args: PartitionerArgs) => number;
	/** Partitions that the client does not know until it asks the broker again */
	added?: number[];
	/** What the broker answers for a partition instead of writing its messages */
	answer?: (partition: number) => Error | undefined;
	/** Gets what the broker has written */
	sent?: unknown[];
}

const metadataOf = (ids: number[]) => ids.map((partitionId) => ({ partitionId }) as PartitionMetadata);

export class FakeKafkaProducer {
	readonly sent: (Message & { partition: number })[] = [];
	/** Requests that the broker got with messages */
	requests = 0;
	private readonly planner: PartitionPlanner;
	private readonly partitioner: (args: PartitionerArgs) => number;
	private partitions = metadataOf([0, 1, 2]);

	constructor(private readonly options: FakeKafkaProducerOptions = {}) {
		const { choose = () => 0 } = options;
		this.planner = new PartitionPlanner(() => choose);
		this.partitioner = this.planner.createPartitioner();
	}

	async createPublisher(codec: Codec = defaultJsonCodec): Promise<KafkaPublisherAdapter> {
		const send = (record: ProducerRecord) => this.send(record);
		const producer = { connect: async () => {}, disconnect: async () => {}, send } as unknown as Producer;
		const publisher = new KafkaPublisherAdapter(producer, this.planner, codec, () => {});
		await publisher.connect();
		return publisher;
	}

	private async send({ topic, messages }: ProducerRecord): Promise<void> {
		const parts = this.assign(topic, messages);
		// Messages for a partition that the topic does not have are dropped without an error
		const known = [...parts].filter(([id]) => this.partitions.some(({ partitionId }) => partitionId === id));
		if (known.length === 0) return;
		this.requests++;
		const errors = known.flatMap(([partition, part]) => {
			const error = this.options.answer?.(partition);
			if (error) return [error];
			const written = part.map((message) => ({ ...message, partition }));
			this.sent.push(...written);
			this.options.sent?.push(...written);
			return [];
		});
		if (errors.length > 0) throw errors[0];
	}

	private assign(topic: string, messages: Message[]): Map<number, Message[]> {
		try {
			return Map.groupBy(messages, (message) =>
				this.partitioner({ topic, partitionMetadata: this.partitions, message })
			);
		} catch (error) {
			// For an answer that its metadata is old the client asks the broker again
			if (error instanceof Error && "type" in error && error.type === "UNKNOWN_TOPIC_OR_PARTITION") {
				this.partitions = [...this.partitions, ...metadataOf(this.options.added?.splice(0) ?? [])];
			}
			throw error;
		}
	}
}
