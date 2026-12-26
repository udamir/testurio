/** Own adapters in `MQAdapters`: Sharded extends Memory, Archived extends Sharded, and Audit extends the one of Kafka */

import { KafkaAdapter } from "@testurio/adapter-kafka";
import type { Codec, IMQAdapter, IMQPublisherAdapter, IMQSubscriberAdapter } from "testurio";

interface MemoryMessage {
	topic: string;
	payload: unknown;
	attempt: number;
}
interface MemoryOptions {
	delay?: number;
}
type Entry<O> = O & { payload: unknown };

export declare class Memory implements IMQAdapter<MemoryMessage, MemoryOptions, Entry<MemoryOptions>> {
	readonly type: "memory";
	createPublisher(codec: Codec): Promise<IMQPublisherAdapter<MemoryOptions, Entry<MemoryOptions>>>;
	createSubscriber(codec?: Codec): Promise<IMQSubscriberAdapter<MemoryMessage>>;
	dispose(): Promise<void>;
}

interface ShardedMessage extends MemoryMessage {
	shard: number;
}
interface ShardedOptions extends MemoryOptions {
	shard?: number;
}

export declare class Sharded extends Memory {
	readonly shards: number;
	createPublisher(codec: Codec): Promise<IMQPublisherAdapter<ShardedOptions, Entry<ShardedOptions>>>;
	createSubscriber(codec?: Codec): Promise<IMQSubscriberAdapter<ShardedMessage>>;
}

interface ArchivedOptions extends ShardedOptions {
	days?: number;
}

export declare class Archived extends Sharded {
	readonly archive: string;
	createPublisher(codec: Codec): Promise<IMQPublisherAdapter<ArchivedOptions, Entry<ArchivedOptions>>>;
}

interface AuditOptions {
	key?: string;
	user: string;
}

export declare class Audit extends KafkaAdapter {
	readonly audit: true;
	createPublisher(codec?: Codec): Promise<IMQPublisherAdapter<AuditOptions, Entry<AuditOptions>>>;
}

declare module "testurio" {
	interface MQAdapters {
		memory: Memory;
		sharded: Sharded;
		archived: Archived;
		audit: Audit;
	}
}
