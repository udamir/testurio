/**
 * Sync Server Hook Builder
 *
 * Builder for handling sync server requests in a declarative way.
 * Extends BaseHookBuilder with server-specific handler methods.
 *
 * Per new design:
 * - Contains NO logic, only data registration
 * - All logic is in the Component
 */

import type { SchemaLike } from "../../validation";
import { type DescribedArguments, PayloadHookBuilder, type ProxyArguments } from "../base/hook-builder";
/**
 * Sync Server Hook Builder
 *
 * Builder for handling requests in a declarative way.
 * Adds handlers to the step that will be executed by the component.
 *
 * @template TPayload - Request payload type (what comes in)
 * @template TResponse - Response type (what mockResponse should return)
 */
export class SyncServerHookBuilder<TPayload = unknown, TResponse = unknown> extends PayloadHookBuilder<TPayload> {
	/**
	 * Add transform handler to modify the request before processing.
	 *
	 * @param args - The function, or a description and the function
	 * @returns this for chaining
	 */
	transform<TResult = TPayload>(
		...args: DescribedArguments<(payload: TPayload) => TResult | Promise<TResult>>
	): SyncServerHookBuilder<TResult, TResponse> {
		return this.addFunction("transform", args);
	}

	/**
	 * Add proxy handler (forward message, optionally transform).
	 * In proxy mode, the transformed payload is sent to the target server.
	 *
	 * @param args - The function, or a description and the function
	 * @returns this for chaining
	 */
	proxy(...args: ProxyArguments<(payload: TPayload) => TPayload | Promise<TPayload>>): this {
		return this.addProxy(args);
	}

	/**
	 * Add mock response handler (return custom response).
	 * Use this to mock a backend response for sync protocols (HTTP, gRPC Unary).
	 * The response type is inferred from the service definition.
	 *
	 * @param args - The function, or a description and the function
	 * @returns this for chaining
	 */
	mockResponse(...args: DescribedArguments<(payload: TPayload) => TResponse | Promise<TResponse>>): this {
		return this.addFunction("mockResponse", args);
	}

	/**
	 * Validate the request payload against a schema.
	 *
	 * No-args: looks up schema from protocol/component registry at runtime.
	 * With schema: uses explicit schema and narrows the type.
	 *
	 * @param schema - Optional explicit schema (overrides registry lookup)
	 * @returns hook builder with validated type
	 */
	validate(): this;
	validate<TOutput>(schema: SchemaLike<TOutput>): SyncServerHookBuilder<TOutput, TResponse>;
	validate<TOutput = TPayload>(schema?: SchemaLike<TOutput>): SyncServerHookBuilder<TOutput, TResponse> {
		const stepParams = this.step.params as Record<string, unknown>;
		return this.addValidation(schema, stepParams.messageType, "request");
	}

	/**
	 * Add delay handler.
	 *
	 * @param args - Delay in ms or a function that returns it, or a description and the delay
	 * @returns this for chaining
	 */
	delay(...args: DescribedArguments<number | (() => number)>): this {
		return this.addDelay(args);
	}

	/**
	 * Drop the message (stop propagation).
	 * In mock mode: returns null to protocol (404/no response)
	 * In proxy mode: doesn't forward to target
	 */
	drop(): this {
		return this.addHandler({
			type: "drop",
			params: {},
		});
	}
}
