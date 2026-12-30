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

import type { SchemaLike, Validated } from "../../validation";
import { type BaseHookBuilder, type DescribedArguments, PayloadHookBuilder } from "../base/hook-builder";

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
	 * Check the response payload with a schema. The message stays as it is: the next function gets it, and not what the
	 * schema returns.
	 *
	 * @param schema - Without it the schema of the component or its protocol checks
	 * @returns hook builder with the type that the schema accepts. Without a schema the type stays
	 */
	validate(): this;
	validate<S extends SchemaLike>(schema: S): SyncClientHookBuilder<Validated<TResponse, S>>;
	validate(schema?: SchemaLike): BaseHookBuilder {
		const stepParams = this.step.params as Record<string, unknown>;
		return this.addValidation(schema, stepParams.messageType, "response");
	}
}
