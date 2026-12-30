/**
 * Subscriber Hook Builder
 *
 * Builder for subscriber hook handlers.
 * Pure data builder - contains NO execution logic.
 */

import type { SchemaLike, Validated } from "../../validation";
import { type BaseHookBuilder, type DescribedArguments, PayloadHookBuilder } from "../base/hook-builder";

/**
 * Subscriber Hook Builder
 *
 * Provides fluent API for adding handlers to subscriber hooks.
 * All methods register handlers - no execution logic here.
 *
 * @template TMessage - Adapter-specific message type
 */
export class SubscriberHookBuilder<TMessage> extends PayloadHookBuilder<TMessage> {
	/**
	 * Add transform handler to modify the message.
	 *
	 * @param args - The function, or a description and the function
	 */
	transform<TResult = TMessage>(
		...args: DescribedArguments<(payload: TMessage) => TResult | Promise<TResult>>
	): SubscriberHookBuilder<TResult> {
		return this.addFunction("transform", args);
	}

	/**
	 * Check the message with a schema. The message stays as it is: the next function gets it, and not what the schema
	 * returns.
	 *
	 * @param schema - For the whole message. Without it the payload is checked with the schema of its topic
	 * @returns hook builder with the type that the schema accepts. Without a schema the type stays
	 */
	validate(): this;
	validate<S extends SchemaLike>(schema: S): SubscriberHookBuilder<Validated<TMessage, S>>;
	validate(schema?: SchemaLike): BaseHookBuilder {
		const stepParams = this.step.params as Record<string, unknown>;
		const topics = stepParams.topics as string[] | undefined;
		return this.addValidation(schema, topics?.[0], "message");
	}

	/**
	 * End the handlers of this step. Other hooks still get the message, and a wait has got it.
	 */
	drop(): this {
		return this.addHandler({
			type: "drop",
			params: {},
		});
	}
}
