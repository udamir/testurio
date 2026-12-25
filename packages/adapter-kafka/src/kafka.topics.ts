/**
 * What has to be known and done on the broker before a consumer starts.
 */

import type { Admin } from "kafkajs";
import type { ConsumerGroup } from "./kafka.group";
import { untilReady } from "./util";

/** Creates the topics of all subscribers of an adapter */
export class TopicCreation {
	/** By topic, while it is being created: test cases that run in parallel often need the same one */
	private readonly running = new Map<string, Promise<unknown>>();

	/**
	 * Create the topics that do not exist. A topic that the consumer creates by asking for it has no
	 * partitions when they are assigned.
	 *
	 * @returns the topics that could not be created, with the reason
	 */
	async createMissing(admin: Admin, topics: string[]): Promise<Map<string, unknown>> {
		// The list may be older than the end of one of these
		const before = new Map(this.running);
		const existing = new Set(await admin.listTopics());
		const failed = new Map<string, unknown>();
		await Promise.all(
			topics.map(async (topic) => {
				if (existing.has(topic)) return;
				try {
					await (this.running.get(topic) ?? before.get(topic) ?? this.create(admin, topic));
				} catch (error) {
					failed.set(topic, error);
				}
			})
		);
		return failed;
	}

	private create(admin: Admin, topic: string): Promise<unknown> {
		const creating = untilReady(() => admin.createTopics({ topics: [{ topic }], waitForLeaders: true })).finally(() =>
			this.running.delete(topic)
		);
		this.running.set(topic, creating);
		return creating;
	}
}

/** Note the end of the topics as the start of the group, except where the group has read before */
export async function noteStarts(admin: Admin, group: ConsumerGroup, topics: string[]): Promise<void> {
	if (topics.length === 0) return;
	const ends = await Promise.all(
		topics.map(async (topic) => ({ topic, partitions: await untilReady(() => admin.fetchTopicOffsets(topic)) }))
	);
	const committed = new Set<string>();
	if (!group.isGenerated) {
		const offsets = await untilReady(() => admin.fetchOffsets({ groupId: group.id, topics }));
		for (const { topic, partitions } of offsets) {
			for (const { partition, offset } of partitions) {
				if (Number(offset) >= 0) committed.add(`${partition} ${topic}`);
			}
		}
	}
	for (const { topic, partitions } of ends) {
		for (const { partition, high } of partitions) {
			if (committed.has(`${partition} ${topic}`) || group.hasStart(topic, partition)) continue;
			group.setStart(topic, partition, high);
		}
	}
}
