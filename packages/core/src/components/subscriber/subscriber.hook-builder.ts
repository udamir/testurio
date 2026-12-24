/**
 * Subscriber Hook Builder
 *
 * Builder for subscriber hook handlers.
 * Pure data builder - contains NO execution logic.
 */

import type { SchemaLike } from "../../validation";
import { type DescribedArguments, PayloadHookBuilder } from "../base/hook-builder";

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
	 * Validate against a schema.
	 *
	 * Without an argument the payload is checked with the schema of its topic, as the component has it.
	 * With one the whole message is checked, and the next handler gets the result.
	 *
	 * @param schema - Optional explicit schema (overrides registry lookup)
	 * @returns hook builder with validated type
	 */
	validate(): this;
	validate<TOutput>(schema: SchemaLike<TOutput>): SubscriberHookBuilder<TOutput>;
	validate<TOutput = TMessage>(schema?: SchemaLike<TOutput>): SubscriberHookBuilder<TOutput> {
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
