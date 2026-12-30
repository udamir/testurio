/**
 * Base Hook Builder
 *
 * Abstract base class for all hook builders.
 * Contains NO execution logic - only handler registration.
 */

import { createError } from "../../errors/create-error";
import { entryCall } from "../../extend/entry";
import type { SchemaLike } from "../../validation";
import { argumentsOf } from "./arguments";
import { noteDeclaration } from "./assertion-runner";
import { withDesc } from "./base.utils";
import { ENDS_CHAIN, isAnswer } from "./handler-types";
import { normalizeRetryPolicy } from "./retry";
import type { RetryOptions, RetryPredicate } from "./retry.types";
import type { Handler, Step } from "./step.types";
import { shownOperation } from "./wait-message";

/** Predicate of assert(): undefined and truthy results pass, everything else and an error fail */
export type AssertPredicate<T> = (value: T) => unknown;

/** `(fn)` or `(description, fn)` */
export type DescribedArguments<F> = [handler: F] | [description: string, handler: F];
/**
 * The function of proxy() may be missing. With one argument only the first form fits, so the compiler says what is wrong
 * with a function. An own signature for a text alone would hide that, or read `{ code: 200 }` as `code: number`.
 *
 * @template TText - A text that is given alone; never for a function, which is no template, and for a variable of the type
 *   string. `string & {}` takes the variable, and plain `string` would hide the text
 */
export type ProxyArguments<F, TText extends string = never> =
	| [handler?: F | `${TText}` | (string & {})]
	| [description: string, handler: F | undefined];

// =============================================================================
// BaseHookBuilder
// =============================================================================

/**
 * Base Hook Builder
 *
 * Abstract base class that provides handler registration functionality.
 * Subclasses implement component-specific handler methods.
 *
 * Key responsibilities:
 * - Register handlers with the step
 * - Update step parameters via setParam
 * - Return `this` for fluent API chaining
 *
 * @example
 * ```typescript
 * class MyHookBuilder extends BaseHookBuilder {
 *   assert(predicate: (p: unknown) => boolean): this {
 *     return this.addHandler({
 *       type: "assert",
 *       params: { predicate },
 *     });
 *   }
 *
 *   transform(handler: (p: unknown) => unknown): this {
 *     return this.addHandler({
 *       type: "transform",
 *       params: { handler },
 *     });
 *   }
 *
 *   timeout(ms: number): this {
 *     return this.setParam("timeout", ms);
 *   }
 * }
 * ```
 */
export abstract class BaseHookBuilder {
	/** Reference to the step - allows direct mutation of handlers and params */
	protected readonly step: Step;
	/** Handler that ended the chain */
	private answer?: string;

	constructor(step: Step) {
		this.step = step;
	}

	/**
	 * Add a handler to the step
	 *
	 * @param handler - Handler to add
	 * @returns this for fluent chaining
	 */
	protected addHandler<T extends BaseHookBuilder = this>(handler: Handler): T {
		if (this.answer) {
			const { component, type: hook } = this.step;
			throw createError("ERR_HANDLER_AFTER_ANSWER", {
				component: component.name,
				componentType: component.kind,
				handler: handler.type,
				answer: this.answer,
				hook,
				operation: shownOperation(this.step),
			});
		}
		if (ENDS_CHAIN.has(handler.type) || isAnswer(handler)) this.answer = handler.type;
		if (handler.type === "assert") noteDeclaration(handler, entryCall() ?? this.addHandler);
		this.step.handlers.push(handler);
		return this as unknown as T;
	}

	/**
	 * Set a parameter on the step
	 *
	 * @param key - Parameter key
	 * @param value - Parameter value
	 * @returns this for fluent chaining
	 */
	protected setParam(key: string, value: unknown): this {
		(this.step.params as Record<string, unknown>)[key] = value;
		return this;
	}

	// =========================================================================
	// Handlers that several components have. Their public methods name the types.
	// =========================================================================

	/** Add a handler that needs a function: transform, mockResponse, mockEvent */
	protected addFunction<F extends (value: never) => unknown, T extends BaseHookBuilder = this>(
		type: string,
		args: DescribedArguments<F>,
		params: Record<string, unknown> = {}
	): T {
		const [description, handler] = argumentsOf(this.step, type).described("handler", ...withDesc<[F]>(args));
		return this.addHandler<T>({ type, description, params: { ...params, handler } });
	}

	/** proxy() also works without a function: the message is sent on as it is */
	protected addProxy<F extends (value: never) => unknown>([first, second]: ProxyArguments<F>): this {
		const [description, handler] = typeof first === "string" ? [first, second] : [undefined, first];
		if (handler !== undefined) argumentsOf(this.step, "proxy").callback("handler", handler);
		return this.addHandler({ type: "proxy", description, params: { handler } });
	}

	protected addValidation<T extends BaseHookBuilder = this>(
		schema: SchemaLike | undefined,
		lookupKey: unknown,
		lookupDirection: string
	): T {
		argumentsOf(this.step, "validate").schema(schema);
		return this.addHandler<T>({ type: "validate", params: { schema, lookupKey, lookupDirection } });
	}

	protected addDelay(args: DescribedArguments<number | (() => number)>): this {
		const [description, ms] = withDesc<[number | (() => number)]>(args);
		if (typeof ms !== "function") argumentsOf(this.step, "delay").duration("ms", ms);
		return this.addHandler({ type: "delay", description, params: { ms } });
	}

	protected setTimeLimit(ms: number): this {
		argumentsOf(this.step, "timeout").timeout("ms", ms);
		return this.setParam("timeout", ms);
	}

	protected setRetry<T>(predicate: RetryPredicate<T>, timeoutOrOptions?: number | RetryOptions): this {
		argumentsOf(this.step, "retry").retry(predicate, timeoutOrOptions);
		return this.setParam("retry", normalizeRetryPolicy(predicate, timeoutOrOptions));
	}
}

/**
 * Hook builder of a step that gets a value: a message, a response or a result.
 *
 * @template TPayload - Type of the value
 */
export abstract class PayloadHookBuilder<TPayload = unknown> extends BaseHookBuilder {
	/**
	 * Check the value. The check fails when the predicate throws or returns false, 0, NaN, null, "" or 0n.
	 * Every other result passes, also none: a predicate that only uses expect() needs no return.
	 *
	 * @example
	 * ```typescript
	 * .assert((value) => value.id === 7)
	 * .assert("has an id", (value) => { expect(value.id).toBeDefined(); })
	 * ```
	 */
	assert(predicate: AssertPredicate<TPayload>): this;
	assert(description: string, predicate: AssertPredicate<TPayload>): this;
	assert(...args: DescribedArguments<AssertPredicate<TPayload>>): this {
		const [description, predicate] = argumentsOf(this.step, "assert").described(
			"predicate",
			...withDesc<[AssertPredicate<TPayload>]>(args)
		);
		return this.addHandler({ type: "assert", description, params: { predicate } });
	}

	/**
	 * Limit of the wait in milliseconds, above 0. The step fails when nothing has arrived until then.
	 */
	timeout(ms: number): this {
		return this.setTimeLimit(ms);
	}
}
