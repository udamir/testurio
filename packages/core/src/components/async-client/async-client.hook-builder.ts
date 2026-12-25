/**
 * Async Client Hook Builder
 *
 * Builder for handling async client events in a declarative way.
 * Extends BaseHookBuilder with client-specific handler methods.
 *
 * Per design:
 * - Contains NO logic, only handler registration
 * - All execution logic is in the Component
 */

import type { SchemaLike } from "../../validation";
import { type DescribedArguments, PayloadHookBuilder } from "../base/hook-builder";

/**
 * Async Client Hook Builder
 *
 * Builder for handling events in a declarative way.
 * Adds handlers to the step that will be executed by the component.
 *
 * @template TPayload - Event payload type from the protocol
 */
export class AsyncClientHookBuilder<TPayload = unknown> extends PayloadHookBuilder<TPayload> {
	/**
	 * Add transform handler to modify the event payload.
	 *
	 * @param args - The function, or a description and the function
	 * @returns new hook builder with transformed type
	 */
	transform<TResult = TPayload>(
		...args: DescribedArguments<(payload: TPayload) => TResult | Promise<TResult>>
	): AsyncClientHookBuilder<TResult> {
		return this.addFunction("transform", args);
	}

	/**
	 * Validate the event payload against a schema.
	 *
	 * No-args: looks up schema from protocol/component registry at runtime.
	 * With schema: uses explicit schema and narrows the type.
	 *
	 * @param schema - Optional explicit schema (overrides registry lookup)
	 * @returns hook builder with validated type
	 */
	validate(): this;
	validate<TOutput>(schema: SchemaLike<TOutput>): AsyncClientHookBuilder<TOutput>;
	validate<TOutput = TPayload>(schema?: SchemaLike<TOutput>): AsyncClientHookBuilder<TOutput> {
		const stepParams = this.step.params as Record<string, unknown>;
		return this.addValidation(schema, stepParams.eventType, "serverMessage");
	}
}
