/**
 * T-08: what the package takes from Playwright is what it expects. A new method, or another place of its options, stops
 * the build.
 */

import type { Locator, Page } from "playwright";
import type { expect } from "playwright/test";
import type { VALUES_BEFORE_OPTIONS } from "../../../packages/browser/src/options-place";
import type { Actions, NoCheck, NoStep, StepsOf } from "../../../packages/browser/src/types";

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Flat<T> = { readonly [K in keyof T]: T[K] };
type MethodsOf<T> = {
	[K in keyof T]: T[K] extends (...args: never[]) => Promise<unknown> ? K : never;
}[keyof T];

/** No action has the name of an own method */
type Clash = Extract<MethodsOf<Locator>, "open" | "expect" | "assert" | "retry" | "not" | "then">;
export const names: Same<Clash, never> = true;

type Options = { signal?: AbortSignal } | undefined;
/** The last signature is the longest one. never: its last argument takes no signal */
type Place<F> = F extends (...args: infer A) => unknown
	? Required<A> extends readonly [...infer V, infer O]
		? Options extends O
			? V["length"]
			: O extends object
				? "signal" extends keyof O
					? V["length"]
					: never
				: never
		: never
	: never;
type Places<T, Skip> = {
	[K in keyof T as K extends Skip ? never : T[K] extends (...args: never[]) => Promise<unknown> ? K : never]: Place<
		T[K]
	>;
};
type LocatorMatchers = ReturnType<typeof expect<Locator>>;
type PageMatchers = ReturnType<typeof expect<Page>>;
/** toHaveAttribute() has two signatures: (name, options) and (name, value, options). withSignal() knows both */
type Wanted = { toHaveAttribute: 2 } & Places<Locator, NoStep> &
	Places<LocatorMatchers, NoCheck | "toHaveAttribute"> &
	Places<PageMatchers, NoCheck>;

export const places: Same<Flat<Wanted>, typeof VALUES_BEFORE_OPTIONS> = true;
export const open: "signal" extends keyof NonNullable<Parameters<Page["goto"]>[1]> ? true : false = true;

/** Every action is there */
export const actions: Same<keyof Actions<Record<never, never>>, Exclude<MethodsOf<Locator>, NoStep>> = true;

/** Both signatures of a matcher are kept */
declare const ui: StepsOf<undefined, { a: (page: Page) => Locator }>;
ui.expect("a").toHaveAttribute("x", { timeout: 1 });
ui.expect("a").toHaveAttribute("x", /y/, { timeout: 1 });
ui.expect("a").not.toHaveAttribute("x");
