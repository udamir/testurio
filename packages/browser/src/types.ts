/**
 * Public types. The steps are generic: every action, matcher and argument has the signature that Playwright gives it.
 */

import type { BrowserContext, BrowserContextOptions, LaunchOptions, Locator, Page } from "playwright";
import type { Expect, expect } from "playwright/test";
import type { AssertPredicate, Lifetime, RetryOptions, RetryPredicate, TargetAddress } from "testurio";

// ─── Component ───

export interface BrowserOptions {
	/** Where the page is: a proxy, or the system itself. A function is asked when a page opens. */
	targetAddress: TargetAddress;
	/** Default: "chromium" */
	browser?: "chromium" | "firefox" | "webkit";
	/**
	 * Options of Playwright for the browser: headless, channel, slowMo, args, proxy.
	 * `timeout` limits its start in ms. Default: 30000, 0 means no limit
	 */
	launch?: Omit<LaunchOptions, "handleSIGINT" | "handleSIGTERM" | "handleSIGHUP">;
	/** Options of Playwright for each test case: viewport, locale, storageState, ignoreHTTPSErrors */
	context?: Omit<BrowserContextOptions, "baseURL">;
	/** Limit of one action, check or navigation in ms. Default: 10000, 0 means no limit */
	timeout?: number;
	/** Keep a trace of Playwright for a failed test case. It holds typed passwords and cookies in clear text. */
	trace?: boolean;
	/** Take no picture of the page when a test case fails */
	withoutScreenshots?: boolean;
	/** Folder of the pictures and traces. Default: ".testurio/browser" */
	outputDir?: string;
	/** When the browser is closed. Every test case gets a new page in any case. Default: "scenario" */
	lifetime?: Lifetime;
}

/** The objects of Playwright for `run()` */
export interface Tab {
	page: Page;
	context: BrowserContext;
	/** With the limit of the component */
	expect: Expect;
	/** Aborted when the step or its test case ends */
	signal: AbortSignal;
}

export interface DialogInfo {
	/** "alert", "confirm", "prompt" or "beforeunload" */
	type: string;
	message: string;
	/** Of a prompt */
	defaultValue: string;
}

/** A dialog that has its answer: only checks can follow */
export interface AnsweredDialog {
	assert(predicate: AssertPredicate<DialogInfo>): this;
	assert(description: string, predicate: AssertPredicate<DialogInfo>): this;
}

/** Without `accept()` the dialog is dismissed */
export interface DialogHook extends AnsweredDialog {
	/** @param text - For a prompt */
	accept(text?: string | (() => string)): AnsweredDialog;
	dismiss(): AnsweredDialog;
}

export interface PageErrorHook {
	assert(predicate: AssertPredicate<Error>): this;
	assert(description: string, predicate: AssertPredicate<Error>): this;
}

export interface RunStep<T> {
	assert(predicate: AssertPredicate<T>): this;
	assert(description: string, predicate: AssertPredicate<T>): this;
	/** Limit for all of the function in ms, above 0. Without it the function ends with the test case. */
	timeout(ms: number): this;
}

/** What `t.use(browser)` gives */
export interface BrowserSteps {
	/** Steps of a page or of a part of it */
	page<P extends PagePath | undefined, E extends Record<string, ElementFinder>>(
		definition: PageDefinition<P, E>
	): StepsOf<P, E>;
	/** Everything of Playwright that has no step */
	run<T>(description: string, work: (tab: Tab) => T | Promise<T>): RunStep<T>;
	/** Answers each dialog that it matches. The first hook that matches answers, those of init() come last. */
	onDialog(options?: { matcher?: (dialog: DialogInfo) => boolean }): DialogHook;
	/** Takes errors that the page throws */
	onPageError(options?: { matcher?: (error: Error) => boolean }): PageErrorHook;
	/** Matcher for the hooks of a server or proxy: only requests that the page of this test case has sent */
	readonly sent: (request: object) => boolean;
}

// ─── Page definition ───

/** Finds an element. What stands after `page` are its parameters. */
export type ElementFinder = (page: Page, ...params: never[]) => Locator;
/** Path of a page, or a function that makes it */
export type PagePath = string | ((...params: never[]) => string);

export type Role = Parameters<Page["getByRole"]>[0];
/** What role() returns: a finder whose type knows the role */
export interface RoleFinder<R extends Role> {
	(page: Page): Locator;
	readonly role: R;
}

export interface PageDefinition<P extends PagePath | undefined, E extends Record<string, ElementFinder>> {
	readonly path: P;
	readonly elements: E;
}

// ─── Values ───

type AnyFunction = (...args: never) => unknown;
/** A value, or a function that gives it when the step runs. Options of Playwright stay plain values. */
type Later<T> = "timeout" extends keyof NonNullable<T> ? T : Exclude<T, AnyFunction> | (() => Exclude<T, AnyFunction>);
type LaterAll<A extends readonly unknown[]> = { [I in keyof A]: Later<A[I]> };

type ParamsOf<F> = F extends (page: Page, ...params: infer A) => Locator ? A : [];
type PathParams<P> = P extends (...params: infer A) => string ? A : [];

// ─── What a role cannot do ───

/** Works on a button, checkbox or radio only when it is `contenteditable`. Refused, because it is nearly always a mistake. */
type Typing = "fill" | "clear";
type Ticking = "check" | "uncheck" | "setChecked";
/** All other entries work in no form of HTML, see tests/unit/browser-roles.test.ts */
export interface RefusedActions {
	button: Typing | Ticking | "selectOption";
	link: Ticking | "selectOption" | "inputValue" | "setInputFiles";
	checkbox: Typing | "selectOption";
	radio: Typing | "selectOption";
}
type RefusedBy<R> = R extends keyof RefusedActions ? RefusedActions[R] : never;
type Fits<F, K> = F extends { role: infer R } ? (K extends RefusedBy<R> ? false : true) : true;

/** "pay", or ["row", "P-1"] for an element with parameters. K: the action, which leaves out elements of a wrong role. */
type Refs<E, K> = {
	[N in keyof E & string]: Fits<E[N], K> extends false
		? never
		: ParamsOf<E[N]> extends readonly []
			? N
			: readonly [name: N, ...params: LaterAll<ParamsOf<E[N]>>] | ([] extends ParamsOf<E[N]> ? N : never);
};

// ─── Actions: every method of a Locator that returns a promise, but for these ───

/**
 * Code in the page has type parameters, which a mapped type loses. Objects of Playwright are no result of a step.
 * `is...()`, `count()` and `all...()` look once, without waiting: that is what expect() is for.
 */
export type NoStep =
	| `evaluate${string}`
	| "waitForFunction"
	| `elementHandle${string}`
	| "all"
	| "normalize"
	| "highlight"
	| "hideHighlight"
	| "screenshot"
	| `is${string}`
	| "count"
	| `all${string}`
	| "dragTo"
	| "type"
	| "ariaSnapshotJSON";

/** Actions that also return a value */
type ActionWithResult = "selectOption";

/** A value of the page. The chain goes on after a check of it. */
export interface ReadStep<T, S> {
	assert(predicate: AssertPredicate<T>): CheckedStep<T, S>;
	assert(description: string, predicate: AssertPredicate<T>): CheckedStep<T, S>;
	/** Read again while the function returns true */
	retry(predicate: RetryPredicate<T>, timeoutOrOptions?: number | RetryOptions): CheckedStep<T, S>;
}
export type CheckedStep<T, S> = S & { assert: ReadStep<T, S>["assert"] };

// ─── Checks: every matcher of Playwright's expect() that returns a promise, but for these ───

/** They need files of the runner of Playwright, or their value has no type */
export type NoCheck = "toHaveScreenshot" | "toMatchAriaSnapshot" | "toHaveJSProperty";

type LocatorMatchers = ReturnType<typeof expect<Locator>>;
type PageMatchers = ReturnType<typeof expect<Page>>;

/** The arguments of a method with one or two signatures. A single `infer` gives those of the last one only. */
type ArgumentsOf<F> = F extends { (...args: infer A): Promise<void>; (...args: infer B): Promise<void> }
	? unknown[] extends A
		? B
		: A | B
	: never;

/** Every object has these. As a call after expect() they would check nothing. */
type OfEveryObject =
	| "toString"
	| "toLocaleString"
	| "valueOf"
	| "hasOwnProperty"
	| "isPrototypeOf"
	| "propertyIsEnumerable";

type Matchers<M, S> = Record<OfEveryObject, never> & {
	[K in keyof M as K extends NoCheck ? never : M[K] extends (...args: never[]) => Promise<void> ? K : never]: (
		...args: ArgumentsOf<M[K]> extends infer A extends readonly unknown[]
			? A extends unknown
				? LaterAll<A>
				: never
			: never
	) => S;
};

// ─── Steps. Interfaces and no aliases: their name stands in an error and in the editor, instead of all methods ───

export interface PageSteps<E> extends Actions<E> {
	/** Check the page: its address and its title */
	expect(): PageChecks<E>;
	/** Check an element. A matcher must follow. */
	expect(element: Refs<E, "expect">[keyof E & string]): ElementChecks<E>;
}
export interface PageWithPath<A extends readonly unknown[], E> extends PageSteps<E> {
	/** Go to the path of the page */
	open(...params: LaterAll<A>): PageSteps<E>;
}
export interface PageChecks<E> extends Matchers<PageMatchers, PageSteps<E>> {
	readonly not: Matchers<PageMatchers, PageSteps<E>>;
}
export interface ElementChecks<E> extends Matchers<LocatorMatchers, PageSteps<E>> {
	readonly not: Matchers<LocatorMatchers, PageSteps<E>>;
}
export type StepsOf<P, E> = [P] extends [undefined] ? PageSteps<E> : PageWithPath<PathParams<P>, E>;

export type Actions<E> = {
	[K in keyof Locator as K extends NoStep
		? never
		: Locator[K] extends (...args: never[]) => Promise<unknown>
			? K
			: never]: Locator[K] extends (...args: infer A) => Promise<infer R>
		? (
				element: Refs<E, K>[keyof E & string],
				...args: LaterAll<A>
			) => K extends ActionWithResult
				? PageSteps<E>
				: Promise<R> extends Promise<void>
					? PageSteps<E>
					: ReadStep<R, PageSteps<E>>
		: never;
};
