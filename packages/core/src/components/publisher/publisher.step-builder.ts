/**
 * Publisher Step Builder
 *
 * Builder for publisher operations.
 * Pure data builder - contains NO execution logic.
 */

import type { ValueOrFactory } from "../base/step.types";
import { BaseStepBuilder } from "../base/step-builder";
import type { DefaultTopics, Payload, Topic, Topics } from "../mq.base";

/**
 * Publisher Step Builder
 *
 * Provides declarative API for publishing messages.
 * All methods register steps - no execution logic here.
 *
 * Uses self-referential constraint `T extends Topics<T>` which:
 * - Does NOT require T to have an index signature
 * - Allows strict typing with specific topic keys
 *
 * @template T - Topics type for topic/payload validation
 * @template TOptions - Adapter-specific publish options
 * @template TBatchMessage - Adapter-specific batch message type
 */
export class PublisherStepBuilder<
	T extends Topics<T> = DefaultTopics,
	TOptions = unknown,
	TBatchMessage = unknown,
> extends BaseStepBuilder {
	/**
	 * Publish a single message to a topic (action step).
	 *
	 * @param topic - Topic name (validated against Topics type)
	 * @param payload - Message payload (typed per topic)
	 * @param options - Adapter-specific publish options
	 */
	publish<K extends Topic<T>>(topic: K, payload: ValueOrFactory<Payload<T, K>>, options?: TOptions): void {
		this.argumentsOf("publish").name("topic", topic);
		this.registerStep({
			type: "publish",
			description: `Publish to ${topic}`,
			params: {
				topic,
				payload,
				options,
			},
			handlers: [],
			mode: "action",
		});
	}

	/**
	 * Publish multiple messages in a batch (action step).
	 *
	 * @param topic - Topic name
	 * @param messages - Adapter-specific batch messages
	 */
	publishBatch<K extends Topic<T>>(topic: K, messages: ValueOrFactory<TBatchMessage[]>): void {
		this.argumentsOf("publishBatch").name("topic", topic);
		this.registerStep({
			type: "publishBatch",
			description: `Publish batch to ${topic}`,
			params: {
				topic,
				messages,
			},
			handlers: [],
			mode: "action",
		});
	}
}
