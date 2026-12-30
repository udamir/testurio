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

import type { SchemaLike, Validated } from "../../validation";
import { argumentsOf } from "../base/arguments";
import {
	type BaseHookBuilder,
	type DescribedArguments,
	PayloadHookBuilder,
	type ProxyArguments,
} from "../base/hook-builder";

/** What a function may return for a message. One without data needs no `return` */
// biome-ignore lint/suspicious/noConfusingVoidType: the result of a function without `return`
export type MessageResult<T> = T | (undefined extends T ? void : never);

/**
 * Async Server Hook Builder
 *
 * Builder for handling messages/events in a declarative way.
 * Adds handlers to the step that will be executed by the component.
 *
 * @template TPayload - What the next function gets: the message, with the type of the schema after validate(schema), or
 *   what transform() has returned
 * @template TEvents - What mockEvent() may send, by name
 * @template TMessage - The message of the service: what transform() and proxy() may return
 */
export class AsyncServerHookBuilder<
	TPayload = unknown,
	TEvents = Record<string, unknown>,
	TMessage = TPayload,
> extends PayloadHookBuilder<TPayload> {
	/**
	 * Change the message. The function returns the message that goes on, everything that the service allows. Without a
	 * result the test case fails, use drop() to stop a message.
	 *
	 * @param args - The function, or a description and the function
	 * @returns hook builder with the type of the result
	 */
	transform<TResult extends MessageResult<TMessage>>(
		handler: (payload: TPayload) => TResult | Promise<TResult>
	): AsyncServerHookBuilder<TResult, TEvents, TMessage>;
	transform<TResult extends MessageResult<TMessage>>(
		description: string,
		handler: (payload: TPayload) => TResult | Promise<TResult>
	): AsyncServerHookBuilder<TResult, TEvents, TMessage>;
	transform<TResult extends MessageResult<TMessage>>(
		...args: DescribedArguments<(payload: TPayload) => TResult | Promise<TResult>>
	): AsyncServerHookBuilder<TResult, TEvents, TMessage> {
		return this.addFunction("transform", args);
	}

	/**
	 * Send event to the client connection that triggered this handler (mock mode).
	 * NOT a broadcast - only sends to the specific connection.
	 *
	 * @param eventType - Event type to send, one of the service
	 * @param args - The function, or a description and the function
	 * @returns this for chaining
	 */
	mockEvent<K extends keyof TEvents & string>(
		eventType: K,
		handler: (payload: TPayload) => MessageResult<TEvents[K]> | Promise<MessageResult<TEvents[K]>>
	): this;
	mockEvent<K extends keyof TEvents & string>(
		eventType: K,
		description: string,
		handler: (payload: TPayload) => MessageResult<TEvents[K]> | Promise<MessageResult<TEvents[K]>>
	): this;
	mockEvent<K extends keyof TEvents & string>(
		eventType: K,
		...args: DescribedArguments<(payload: TPayload) => MessageResult<TEvents[K]> | Promise<MessageResult<TEvents[K]>>>
	): this {
		argumentsOf(this.step, "mockEvent").name("eventType", eventType);
		return this.addFunction("mockEvent", args, { eventType });
	}

	/**
	 * Send the message on. A function may change it, and returns a whole message of the service.
	 *
	 * @param args - The function, or a description and the function
	 * @returns hook builder with the message that goes on. Without a function the type stays
	 */
	proxy(): this;
	proxy<TResult extends TMessage, TText extends string = never>(
		...args: ProxyArguments<(payload: TPayload) => TResult | Promise<TResult>, TText>
	): AsyncServerHookBuilder<[TText] extends [never] ? TResult & TMessage : TPayload, TEvents, TMessage>;
	proxy(...args: ProxyArguments<(payload: TPayload) => unknown>): BaseHookBuilder {
		return this.addProxy(args);
	}

	/**
	 * Check the message/event payload with a schema. The message stays as it is: the next function gets it, and not what the
	 * schema returns.
	 *
	 * @param schema - Without it the schema of the component or its protocol checks
	 * @returns hook builder with the type that the schema accepts. Without a schema the type stays
	 */
	validate(): this;
	validate<S extends SchemaLike>(schema: S): AsyncServerHookBuilder<Validated<TPayload, S>, TEvents, TMessage>;
	validate(schema?: SchemaLike): BaseHookBuilder {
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
	 * // Link on a message that tells who the client is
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
