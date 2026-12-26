/**
 * Which partition a message goes to.
 */

import type { ICustomPartitioner, Message } from "kafkajs";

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

/**
 * The option `partition` of a message wins, also over a partitioner of the user that does not look at it. The
 * client asks for the partitions of all messages before it sends the first one.
 *
 * It keeps what it knows of a topic for 5 minutes, so a partition may be new. Only the second time it is missing.
 */
export function checkedPartitioner(create: ICustomPartitioner): ICustomPartitioner {
	return () => {
		const choose = create();
		const asked = new WeakSet<Message>();
		return (args) => {
			const { message, partitionMetadata } = args;
			const partition = message.partition ?? choose(args);
			const known = new Set(partitionMetadata.map(({ partitionId }) => partitionId));
			if (known.has(partition)) return partition;
			if (asked.has(message)) throw new MissingPartitionError(message, partition, known);
			asked.add(message);
			throw new StaleMetadataError(`partition ${partition} of "${args.topic}" is not known, asking the broker again`);
		};
	};
}
