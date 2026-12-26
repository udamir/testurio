/** Mistakes in `MQAdapters`: a `type` that is no literal, and the interface itself. They must not replace others. */

import type {
	Codec,
	IMQAdapter,
	IMQPublisherAdapter,
	IMQSubscriberAdapter,
	PublishOptions,
	QueueMessage,
} from "testurio";

export declare class LooseType implements IMQAdapter<QueueMessage, PublishOptions, { payload: unknown }> {
	readonly type: string;
	createPublisher(codec: Codec): Promise<IMQPublisherAdapter<PublishOptions, { payload: unknown }>>;
	createSubscriber(codec?: Codec): Promise<IMQSubscriberAdapter<QueueMessage>>;
	dispose(): Promise<void>;
}

declare module "testurio" {
	interface MQAdapters {
		loose: LooseType;
		face: IMQAdapter<QueueMessage, PublishOptions, { payload: unknown }>;
	}
}
