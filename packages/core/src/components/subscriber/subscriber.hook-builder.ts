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
	 * Validate the message payload against a schema.
	 *
	 * No-args: looks up schema from component registry at runtime.
	 * With schema: uses explicit schema and narrows the type.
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
	 * Drop the message (stop processing).
	 */
	drop(): this {
		return this.addHandler({
			type: "drop",
			params: {},
		});
	}
}
