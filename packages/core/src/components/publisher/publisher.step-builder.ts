/**
 * Publisher Step Builder
 *
 * Builder for publisher operations.
 * Pure data builder - contains NO execution logic.
 */

import type { ValueOrFactory } from "../base/step.types";
import { BaseStepBuilder } from "../base/step-builder";
import type {
	BatchOf,
	DefaultTopics,
	Exact,
	IMQAdapter,
	OnlyFields,
	OptionsOf,
	Payload,
	PublishName,
	Topics,
	UnknownPublisherAdapter,
} from "../mq.base";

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
 * @template A - The adapter
 */
export class PublisherStepBuilder<
	T extends Topics<T> = DefaultTopics,
	A extends IMQAdapter = UnknownPublisherAdapter,
> extends BaseStepBuilder {
	/** For the compiler only: a Publisher of other topics or of another adapter has another type */
	protected declare readonly _types?: { topics: T; adapter: A };

	/**
	 * Publish a single message to a topic (action step).
	 *
	 * @param topic - Topic name (validated against Topics type)
	 * @param payload - Message payload (typed per topic)
	 * @param options - Adapter-specific publish options, or a function that returns them, or undefined, when an earlier
	 *   step has to end before they are known. It is called after the one of the payload.
	 */
	publish<K extends PublishName<T, A>, O extends OptionsOf<A>, R extends OptionsOf<A> | undefined>(
		topic: K,
		payload: ValueOrFactory<Payload<T, K>>,
		options?: (O & Exact<O, OptionsOf<A>>) | (() => R & Exact<R, OptionsOf<A>>)
	): void {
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
	 * Publish multiple messages in a batch (action step). An empty batch sends nothing.
	 *
	 * @param topic - Topic name
	 * @param messages - Entries `{ payload, ... }` with the options of the adapter, or a function that returns them
	 */
	publishBatch<K extends PublishName<T, A>, E extends BatchOf<A, Payload<T, K>>, F extends PropertyKey>(
		topic: K,
		messages:
			| readonly (BatchOf<A, Payload<T, K>> & OnlyFields<F, BatchOf<A, Payload<T, K>>>)[]
			| (() => readonly (E & Exact<E, BatchOf<A, Payload<T, K>>>)[])
	): void {
		const check = this.argumentsOf("publishBatch");
		check.name("topic", topic);
		if (!Array.isArray(messages) && typeof messages !== "function") {
			throw check.invalid("messages", "a list of messages or a function that returns one", messages);
		}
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
