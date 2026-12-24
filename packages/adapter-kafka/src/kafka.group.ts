/**
 * A consumer group as the subscribers of one adapter use it.
 */

import type { Consumer } from "kafkajs";
import { createError } from "testurio/internal";
import { Queue } from "./util";

export interface GroupMember {
	/** All topics of its consumer */
	topicNames(): string[];
	/** Set as soon as it closes */
	readonly closing?: Promise<void>;
}

export class ConsumerGroup {
	private readonly members = new Set<GroupMember>();
	/**
	 * Where reading starts, by topic and partition, until the first message of the partition arrives.
	 * They are found out before subscribe() resolves: Kafka itself takes the end of a topic at the
	 * moment of the first fetch, which skips what was published before it.
	 */
	private readonly starts = new Map<string, Map<number, string>>();
	/** Subscriptions run one after another: a new one has to see the offsets of the others */
	readonly changes = new Queue();

	constructor(
		readonly id: string,
		/** Made by the adapter for one subscriber */
		readonly isGenerated: boolean
	) {}

	/**
	 * Take a member in, or give it more topics. The assignment of a group knows only the topics of the
	 * member that makes it, so all members need the same.
	 */
	async enter(member: GroupMember, topics: string[]): Promise<void> {
		const others = [...this.members].filter((other) => other !== member);
		for (const other of others) {
			const used = other.topicNames();
			if (other.closing || used.length === 0 || isSameSet(used, topics)) continue;
			throw createError("ERR_SUBSCRIBE", {
				topics,
				groupId: this.id,
				reason: `consumer group "${this.id}" is used by another test case for other topics (${used.join(", ")})`,
				hint: "remove defaultSubscribeParams.groupId, then every test case gets a group of its own.",
			});
		}
		this.members.add(member);
		await Promise.allSettled(others.map((other) => other.closing));
	}

	leave(member: GroupMember): void {
		this.members.delete(member);
		// The next one asks the broker for what the group has read
		if (this.members.size === 0) this.starts.clear();
	}

	hasStart(topic: string, partition: number): boolean {
		return this.starts.get(topic)?.has(partition) ?? false;
	}

	setStart(topic: string, partition: number, offset: string): void {
		const partitions = this.starts.get(topic) ?? new Map<number, string>();
		this.starts.set(topic, partitions.set(partition, offset));
	}

	/** A message of the partition has arrived, so the group has an offset of its own there */
	settle(topic: string, partition: number): void {
		this.starts.get(topic)?.delete(partition);
	}

	/** Has to run at every join, before the consumer fetches. A second time does no harm: nothing was read. */
	seekStarts(consumer: Consumer, assignment: Record<string, number[]>): void {
		for (const [topic, partitions] of Object.entries(assignment)) {
			for (const partition of partitions) {
				const offset = this.starts.get(topic)?.get(partition);
				if (offset !== undefined) consumer.seek({ topic, partition, offset });
			}
		}
	}
}

function isSameSet(first: string[], second: string[]): boolean {
	const names = new Set(first);
	return names.size === new Set(second).size && second.every((name) => names.has(name));
}
