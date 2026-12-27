/**
 * Which partition a message goes to.
 */

import type { ICustomPartitioner, Message, Producer } from "kafkajs";
import { untilReady } from "./util";

/** The client would drop the message without an error, and send the others */
export class MissingPartitionError extends Error {
	/**
	 * @param refused - The first message of a batch that has a wrong one
	 * @param known - The partitions of the topic
	 */
	constructor(
		readonly refused: Message,
		readonly partition: number,
		readonly known: ReadonlySet<number>
	) {
		super(`the topic has no partition ${partition}`);
	}
}

/** For this type the client asks the broker for the partitions again, and repeats the call */
class StaleMetadataError extends Error {
	readonly type = "UNKNOWN_TOPIC_OR_PARTITION";
}

/** The client sends nothing for a partition that the topic does not have */
const NOWHERE = -1;

/** Messages that only look for their partitions */
interface Plan {
	readonly partitions: Map<Message, number>;
	/** The client keeps what it knows of a topic for 5 minutes, so a missing partition may be new. It asks once. */
	isFresh: boolean;
}

/**
 * Chooses the partitions of all messages before the first one is sent. The client can do that only while it sends,
 * and would then send all of them together: when the broker refuses one partition, for example because it is new and
 * has no leader yet, the client repeats those that were written as well.
 */
export class PartitionPlanner {
	private readonly plans = new WeakMap<Message, Plan>();

	/** @param choose - For messages without the option `partition` */
	constructor(private readonly choose: ICustomPartitioner) {}

	/** For the producer that `plan()` gets */
	readonly createPartitioner: ICustomPartitioner = () => {
		const choose = this.choose();
		return (args) => {
			const { topic, message, partitionMetadata } = args;
			const plan = this.plans.get(message);
			const partition = message.partition ?? choose(args);
			const known = new Set(partitionMetadata.map(({ partitionId }) => partitionId));
			if (!known.has(partition)) {
				if (plan?.isFresh) throw new MissingPartitionError(message, partition, known);
				if (plan) plan.isFresh = true;
				throw new StaleMetadataError(`partition ${partition} of "${topic}" is not known, asking the broker again`);
			}
			if (!plan) return partition;
			plan.partitions.set(message, partition);
			return NOWHERE;
		};
	};

	/** Sends nothing. Fails when the topic does not have one of the partitions. */
	async plan(producer: Producer, topic: string, messages: Message[]): Promise<ReadonlyMap<Message, number>> {
		const plan: Plan = { partitions: new Map(), isFresh: false };
		for (const message of messages) this.plans.set(message, plan);
		await untilReady(() => producer.send({ topic, messages }));
		return plan.partitions;
	}
}
