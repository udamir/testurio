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

import type { SchemaLike, Validated } from "../../validation";
import { type BaseHookBuilder, type DescribedArguments, PayloadHookBuilder } from "../base/hook-builder";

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
	 * Check the event payload with a schema. The message stays as it is: the next function gets it, and not what the
	 * schema returns.
	 *
	 * @param schema - Without it the schema of the component or its protocol checks
	 * @returns hook builder with the type that the schema accepts. Without a schema the type stays
	 */
	validate(): this;
	validate<S extends SchemaLike>(schema: S): AsyncClientHookBuilder<Validated<TPayload, S>>;
	validate(schema?: SchemaLike): BaseHookBuilder {
		const stepParams = this.step.params as Record<string, unknown>;
		return this.addValidation(schema, stepParams.eventType, "serverMessage");
	}
}
