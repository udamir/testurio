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
import type { SchemaLike, Validated } from "../../validation";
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
 * @template TPayload - What the next function gets: the message, with the type of the schema after validate(schema), or
 *   what transform() has returned
 * @template TResponse - Response type (what mockResponse should return)
 * @template TSent - What transform() and proxy() may return as well, where the receiver gets another value than the one
 *   that was sent
 * @template TMessage - The message of the service: what transform() and proxy() may return
 */
export class SyncServerHookBuilder<
	TPayload = unknown,
	TResponse = unknown,
	TSent = never,
	TMessage = TPayload,
> extends PayloadHookBuilder<TPayload> {
	/**
	 * Change the request or the response. The function returns the message that goes on, everything that the service
	 * allows.
	 *
	 * @param args - The function, or a description and the function
	 * @returns hook builder with the type of the result
	 */
	transform<TResult extends TMessage | TSent>(
		handler: (payload: TPayload) => TResult | Promise<TResult>
	): SyncServerHookBuilder<TResult, TResponse, TSent, TMessage>;
	transform<TResult extends TMessage | TSent>(
		description: string,
		handler: (payload: TPayload) => TResult | Promise<TResult>
	): SyncServerHookBuilder<TResult, TResponse, TSent, TMessage>;
	transform<TResult extends TMessage | TSent>(
		...args: DescribedArguments<(payload: TPayload) => TResult | Promise<TResult>>
	): SyncServerHookBuilder<TResult, TResponse, TSent, TMessage> {
		return this.addFunction("transform", args);
	}

	/**
	 * Send the message on. A function may change it, and returns a whole message of the service.
	 *
	 * @param args - The function, or a description and the function. It returns the message as it arrived, or as
	 *   a client or a mock writes it, for example with a FormData as body.
	 * @returns hook builder with the message that goes on. Without a function the type stays
	 */
	proxy(): this;
	proxy<TResult extends TMessage, TText extends string = never>(
		...args: ProxyArguments<(payload: TPayload) => TResult | Promise<TResult>, TText>
	): SyncServerHookBuilder<[TText] extends [never] ? TResult & TMessage : TPayload, TResponse, TSent, TMessage>;
	proxy(
		...args: DescribedArguments<(payload: TPayload) => TMessage | TSent | Promise<TMessage | TSent>>
	): SyncServerHookBuilder<TMessage | TSent, TResponse, TSent, TMessage>;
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
	 * Check the request payload with a schema. The message stays as it is: the next function gets it, and not what the
	 * schema returns.
	 *
	 * @param schema - Without it the schema of the component or its protocol checks
	 * @returns hook builder with the type that the schema accepts. Without a schema the type stays
	 */
	validate(): this;
	validate<S extends SchemaLike>(schema: S): SyncServerHookBuilder<Validated<TPayload, S>, TResponse, TSent, TMessage>;
	validate(schema?: SchemaLike): BaseHookBuilder {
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
