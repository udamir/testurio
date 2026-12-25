/**
 * Sync Client Hook Builder
 *
 * Builder for handling sync client responses in a declarative way.
 * Extends BaseHookBuilder with response-specific handler methods.
 *
 * Per design:
 * - Contains NO logic, only handler registration
 * - All execution logic is in the Component
 */

import type { SchemaLike } from "../../validation";
import { type DescribedArguments, PayloadHookBuilder } from "../base/hook-builder";

/**
 * Sync Client Hook Builder
 *
 * Builder for handling responses in a declarative way.
 * Adds handlers to the step that will be executed by the component.
 *
 * @template TResponse - Response type from the protocol
 */
export class SyncClientHookBuilder<TResponse = unknown> extends PayloadHookBuilder<TResponse> {
	/**
	 * Add transform handler to modify the response.
	 *
	 * @param args - The function, or a description and the function
	 * @returns this for chaining
	 */
	transform<TResult = TResponse>(
		...args: DescribedArguments<(payload: TResponse) => TResult | Promise<TResult>>
	): SyncClientHookBuilder<TResult> {
		return this.addFunction("transform", args);
	}

	/**
	 * Validate the response payload against a schema.
	 *
	 * No-args: looks up schema from protocol/component registry at runtime.
	 * With schema: uses explicit schema and narrows the type.
	 *
	 * @param schema - Optional explicit schema (overrides registry lookup)
	 * @returns hook builder with validated type
	 */
	validate(): this;
	validate<TOutput>(schema: SchemaLike<TOutput>): SyncClientHookBuilder<TOutput>;
	validate<TOutput = TResponse>(schema?: SchemaLike<TOutput>): SyncClientHookBuilder<TOutput> {
		const stepParams = this.step.params as Record<string, unknown>;
		return this.addValidation(schema, stepParams.messageType, "response");
	}
}
