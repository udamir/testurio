/**
 * Async Server Hook Builder
 *
 * Builder for handling async server messages/events in a declarative way.
 * Extends BaseHookBuilder with server-specific handler methods.
 *
 * Per design:
 * - Contains NO logic, only handler registration
 * - All execution logic is in the Component
 */

import type { SchemaLike } from "../../validation";
import { argumentsOf } from "../base/arguments";
import { type DescribedArguments, PayloadHookBuilder, type ProxyArguments } from "../base/hook-builder";

/**
 * Async Server Hook Builder
 *
 * Builder for handling messages/events in a declarative way.
 * Adds handlers to the step that will be executed by the component.
 *
 * @template TPayload - Message/event payload type (what comes in)
 */
export class AsyncServerHookBuilder<TPayload = unknown> extends PayloadHookBuilder<TPayload> {
	/**
	 * Add transform handler to modify the payload.
	 *
	 * @param args - The function, or a description and the function
	 * @returns new hook builder with transformed type
	 */
	transform<TResult = TPayload>(
		...args: DescribedArguments<(payload: TPayload) => TResult | Promise<TResult>>
	): AsyncServerHookBuilder<TResult> {
		return this.addFunction("transform", args);
	}

	/**
	 * Send event to the client connection that triggered this handler (mock mode).
	 * NOT a broadcast - only sends to the specific connection.
	 *
	 * @param eventType - Event type to send
	 * @param args - The function, or a description and the function
	 * @returns this for chaining
	 */
	mockEvent<TEvent = unknown>(
		eventType: string,
		...args: DescribedArguments<(payload: TPayload) => TEvent | Promise<TEvent>>
	): this {
		argumentsOf(this.step, "mockEvent").name("eventType", eventType);
		return this.addFunction("mockEvent", args, { eventType });
	}

	/**
	 * Add proxy handler (forward message to backend, optionally transform).
	 * In proxy mode, the transformed payload is sent to the backend server.
	 *
	 * @param args - The function, or a description and the function
	 * @returns this for chaining
	 */
	proxy(...args: ProxyArguments<(payload: TPayload) => TPayload | Promise<TPayload>>): this {
		return this.addProxy(args);
	}

	/**
	 * Validate the message/event payload against a schema.
	 *
	 * No-args: looks up schema from protocol/component registry at runtime.
	 * With schema: uses explicit schema and narrows the type.
	 *
	 * @param schema - Optional explicit schema (overrides registry lookup)
	 * @returns hook builder with validated type
	 */
	validate(): this;
	validate<TOutput>(schema: SchemaLike<TOutput>): AsyncServerHookBuilder<TOutput>;
	validate<TOutput = TPayload>(schema?: SchemaLike<TOutput>): AsyncServerHookBuilder<TOutput> {
		const stepParams = this.step.params as Record<string, unknown>;
		return this.addValidation(
			schema,
			stepParams.messageType ?? stepParams.eventType,
			stepParams.eventType ? "serverMessage" : "clientMessage"
		);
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
	 * Drop the message (stop processing, don't forward in proxy mode).
	 */
	drop(): this {
		return this.addHandler({
			type: "drop",
			params: {},
		});
	}

	/**
	 * Link the connection to a string identifier when this hook fires.
	 * The linkId can then be used to filter messages, send events, or disconnect.
	 *
	 * @param linkId - The string identifier to link this connection to
	 * @returns this for chaining
	 *
	 * @example
	 * ```typescript
	 * // Link on connection (order-based)
	 * srv.onConnection().link("client1");
	 *
	 * // Link on auth message (identity-based)
	 * srv.onMessage("Login", { matcher: (p) => p.username === "alice" })
	 *   .link("alice")
	 *   .mockEvent("LoginSuccess", () => ({ status: "ok" }));
	 *
	 * // Use linkId for filtering
	 * srv.onMessage("Data", { linkId: "alice" })
	 *   .mockEvent("Response", (p) => p);
	 * ```
	 */
	link(linkId: string): this {
		argumentsOf(this.step, "link").name("linkId", linkId);
		return this.addHandler({
			type: "link",
			description: `Link connection to ${linkId}`,
			params: { linkId },
		});
	}
}
