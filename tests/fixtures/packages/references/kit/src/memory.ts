import type { Codec, IMQAdapter, IMQPublisherAdapter, IMQSubscriberAdapter } from "testurio";

export interface MemoryMessage {
	topic: string;
	payload: unknown;
	attempt: number;
}
export interface MemoryOptions {
	delay?: number;
}
export interface MemoryEntry extends MemoryOptions {
	payload: unknown;
}

class BaseAdapter implements IMQAdapter<MemoryMessage, MemoryOptions, MemoryEntry> {
	readonly type: string = "base";
	createPublisher(_codec: Codec): Promise<IMQPublisherAdapter<MemoryOptions, MemoryEntry>> {
		throw new Error("types only");
	}
	createSubscriber(_codec?: Codec): Promise<IMQSubscriberAdapter<MemoryMessage>> {
		throw new Error("types only");
	}
	async dispose() {}
}

/** The registration is next to the class, so whoever sees the class sees it */
export class MemoryAdapter extends BaseAdapter {
	override readonly type = "memory";
}

/** Its registration is in register.ts, which only somebody who imports it sees */
export class LateAdapter extends BaseAdapter {
	override readonly type = "late";
}

declare module "testurio" {
	interface MQAdapters {
		memory: MemoryAdapter;
	}
}
