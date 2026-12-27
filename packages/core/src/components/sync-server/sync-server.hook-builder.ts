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

import type { UsageError } from "../../errors/testurio-error";
import type { SchemaLike } from "../../validation";
import { type ArgumentCheck, argumentsOf } from "../base/arguments";
import {
	type BaseHookBuilder,
	type DescribedArguments,
	PayloadHookBuilder,
	type ProxyArguments,
} from "../base/hook-builder";

/** The method only makes sense for a proxy */
export function needsTarget(check: ArgumentCheck): UsageError {
	return check.invalid("targetAddress", "set in the options of the server", undefined, NEEDS_TARGET);
}

const NEEDS_TARGET = "it needs targetAddress, the address of the backend to which the proxy sends requests.";

/**
 * Sync Server Hook Builder
 *
 * Builder for handling requests in a declarative way.
 * Adds handlers to the step that will be executed by the component.
 *
 * @template TPayload - Request payload type (what comes in)
 * @template TResponse - Response type (what mockResponse should return)
 * @template TSent - What proxy() may return as well, where the receiver gets another value than the one that was sent
 */
export class SyncServerHookBuilder<
	TPayload = unknown,
	TResponse = unknown,
	TSent = never,
> extends PayloadHookBuilder<TPayload> {
	/**
	 * Add transform handler to modify the request before processing.
	 *
	 * @param args - The function, or a description and the function
	 * @returns this for chaining
	 */
	transform<TResult = TPayload>(
		...args: DescribedArguments<(payload: TPayload) => TResult | Promise<TResult>>
	): SyncServerHookBuilder<TResult, TResponse, TSent> {
		return this.addFunction("transform", args);
	}

	/**
	 * Add proxy handler (forward message, optionally transform).
	 * In proxy mode, the transformed payload is sent to the target server.
	 *
	 * @param args - The function, or a description and the function. It returns the message as it arrived, or as
	 *   a client or a mock writes it, for example with a FormData as body.
	 * @returns this for chaining
	 */
	proxy(...args: ProxyArguments<(payload: TPayload) => TPayload | Promise<TPayload>>): this;
	proxy(
		...args: DescribedArguments<(payload: TPayload) => TPayload | TSent | Promise<TPayload | TSent>>
	): SyncServerHookBuilder<TPayload | TSent, TResponse, TSent>;
	proxy(...args: ProxyArguments<(payload: TPayload) => unknown>): BaseHookBuilder {
		const { component } = this.step;
		if ("isProxy" in component && !component.isProxy) throw needsTarget(argumentsOf(this.step, "proxy"));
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
	validate<TOutput>(schema: SchemaLike<TOutput>): SyncServerHookBuilder<TOutput, TResponse, TSent>;
	validate<TOutput = TPayload>(schema?: SchemaLike<TOutput>): SyncServerHookBuilder<TOutput, TResponse, TSent> {
		const stepParams = this.step.params as Record<string, unknown>;
		return this.addValidation(schema, stepParams.messageType, this.step.type === "onResponse" ? "response" : "request");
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
	 * The client gets no answer: HTTP closes its connection. A proxy sends nothing to the target.
	 */
	drop(): this {
		return this.addHandler({
			type: "drop",
			params: {},
		});
	}
}
