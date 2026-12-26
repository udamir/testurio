/**
 * Checks of the arguments of steps and handlers, at the call that has the mistake.
 */

import { DURATION, isDuration, isObject, isSchema } from "../../errors/checks";
import { createError } from "../../errors/create-error";
import { describeValue } from "../../errors/shorten";
import type { UsageError } from "../../errors/testurio-error";
import type { Component } from "./base.types";
import { componentRef } from "./component-options";
import type { RetryOptions, RetryPredicate } from "./retry.types";
import type { Step } from "./step.types";

type AnyFunction = (...args: never[]) => unknown;

/** Client "api" */
export function describeComponent({ kind, name }: Pick<Component, "kind" | "name">): string {
	return componentRef(kind ?? "Component", name);
}

/** Checks the arguments of one method of a component */
export class ArgumentCheck {
	constructor(
		private readonly component: Pick<Component, "kind" | "name">,
		private readonly method: string
	) {}

	invalid(argument: string, expected: string, value: unknown, hint?: string): UsageError {
		return createError("ERR_INVALID_ARGUMENT", {
			owner: describeComponent(this.component),
			method: this.method,
			argument,
			expected,
			received: describeValue(value),
			hint,
		});
	}

	/** Name of an operation, a message, a topic or a link */
	name(argument: string, value: unknown): void {
		if (typeof value !== "string" || !value.trim()) throw this.invalid(argument, "a text that is not empty", value);
	}

	names(argument: string, value: unknown): void {
		if (!Array.isArray(value) || value.length === 0) throw this.invalid(argument, "a list that is not empty", value);
		value.forEach((name, index) => {
			this.name(`${argument}[${index}]`, name);
		});
	}

	callback<T extends AnyFunction>(argument: string, value: T | undefined, hint?: string): T {
		if (typeof value !== "function") throw this.invalid(argument, "a function", value, hint);
		return value;
	}

	/** (fn) or (description, fn) */
	described<T extends AnyFunction>(
		argument: string,
		description: string | undefined,
		value: T | undefined
	): [string | undefined, T] {
		const hint =
			description === undefined
				? undefined
				: `write ${this.method}("${description}", (value) => ...): the description comes first, the function second.`;
		return [description, this.callback(argument, value, hint)];
	}

	/** Limit of a wait or a retry. With 0 it could never succeed. */
	timeout(argument: string, value: unknown): void {
		this.duration(argument, value);
		if (value === 0) throw this.invalid(argument, "above 0", value, "use a value above 0.");
	}

	duration(argument: string, value: unknown): void {
		if (!isDuration(value)) throw this.invalid(argument, DURATION, value);
	}

	schema(value: unknown): void {
		if (value !== undefined && !isSchema(value)) {
			throw this.invalid("schema", "an object with a parse() function, for example of zod", value);
		}
	}

	/** The options of a hook: a matcher, and further ones of the method */
	hookOptions(value: unknown, known: readonly string[] = ["matcher"]): void {
		if (value === undefined) return;
		this.knownKeys("options", value, known);
		this.strictOrder(value.strictOrder);
		if (value.matcher !== undefined && typeof value.matcher !== "function") {
			throw this.invalid("options.matcher", "a function", value.matcher);
		}
		if (value.linkId !== undefined) this.name("options.linkId", value.linkId);
	}

	strictOrder(value: unknown): void {
		if (value !== undefined && typeof value !== "boolean") {
			throw this.invalid("options.strictOrder", "true or false", value);
		}
	}

	retry(predicate: RetryPredicate<never> | undefined, timeoutOrOptions?: number | RetryOptions): void {
		this.callback("predicate", predicate);
		if (timeoutOrOptions === undefined) return;
		if (typeof timeoutOrOptions === "number") {
			this.timeout("timeout", timeoutOrOptions);
			return;
		}

		this.knownKeys("options", timeoutOrOptions, ["timeout", "interval", "retryOnError"]);
		const { timeout, interval, retryOnError } = timeoutOrOptions;
		if (timeout !== undefined) this.timeout("options.timeout", timeout);
		if (interval !== undefined) this.duration("options.interval", interval);
		if (retryOnError !== undefined && typeof retryOnError !== "boolean") {
			throw this.invalid("options.retryOnError", "true or false", retryOnError);
		}
	}

	private knownKeys(
		argument: string,
		value: unknown,
		known: readonly string[]
	): asserts value is Record<string, unknown> {
		if (!isObject(value)) throw this.invalid(argument, "an object", value);
		for (const key of Object.keys(value)) {
			if (!known.includes(key)) {
				throw this.invalid(`${argument}.${key}`, `one of ${known.join(", ")}`, "an unknown option");
			}
		}
	}
}

/** For a handler that is added to a step */
export function argumentsOf(step: Step, method: string): ArgumentCheck {
	return new ArgumentCheck(step.component, method);
}
