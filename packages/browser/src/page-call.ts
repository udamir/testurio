/**
 * What a step does in the page: recorded by the builder, run by the component.
 */

import type { Page } from "playwright";
import type { RetryPolicy } from "testurio/internal";
import { withSignal } from "./options-place.js";
import type { Tab } from "./types.js";

/** Actions whose text is never shown */
export const TYPING: ReadonlySet<string> = new Set(["fill", "pressSequentially"]);

type AnyFunction = (...args: unknown[]) => unknown;

export function isFunction(value: unknown): value is AnyFunction {
	return typeof value === "function";
}

/** A page definition as JavaScript can give it */
export interface PageParts {
	path?: unknown;
	elements: object;
}

/** One recorded call. It is the `params` of its step. */
export class PageCall {
	/** Set by retry() */
	retry?: RetryPolicy<unknown>;
	/** Of a check: missing until the matcher is called */
	method?: string;
	args: readonly unknown[] = [];
	/** Of a check: `.not` */
	isNot = false;
	/** The element has the name of a secret: neither its value nor the expected one is shown */
	isSecret = false;

	constructor(
		readonly kind: "open" | "action" | "check",
		readonly definition: PageParts,
		/** "pay" or ["row", "P-1"]; undefined for the page itself */
		readonly element?: unknown
	) {}
}

/** The function of the user behind `run()` */
export class OwnWork {
	/** Set by timeout() */
	timeout?: number;

	constructor(
		readonly description: string,
		readonly work: (tab: Tab) => unknown
	) {}
}

/** Name and parameters of an element: "pay" or ["row", "P-1"] */
export function elementOf(ref: unknown): { name: string; params: readonly unknown[] } {
	const [name, ...params]: unknown[] = Array.isArray(ref) ? ref : [ref];
	return { name: String(name), params };
}

export interface CallContext {
	tab: Tab;
	/** Calls a function of the user, `name` is for the message of its error */
	callUser<T>(name: string, run: () => T): Promise<T>;
	/** The step is about the element that this function finds with these parameters */
	onFound(finder: unknown, ...params: unknown[]): void;
	/** The element has the text now. `target` is the object that has typed it. */
	onTyped(target: object, text: string): Promise<void>;
	/** The method is not one of the installed Playwright */
	unknownMethod(method: string): Error;
}

async function valuesOf(args: readonly unknown[], name: string, { callUser }: CallContext): Promise<unknown[]> {
	const values: unknown[] = [];
	for (const arg of args) values.push(isFunction(arg) ? await callUser(name, () => arg()) : arg);
	return values;
}

async function find({ definition, element }: PageCall, context: CallContext): Promise<object> {
	const { name, params } = elementOf(element);
	const finder: unknown = Reflect.get(definition.elements, name);
	const values = await valuesOf(params, `a parameter of element "${name}"`, context);
	context.onFound(finder, ...values);
	return Object(
		isFunction(finder) && (await context.callUser(`element "${name}"`, () => finder(context.tab.page, ...values)))
	);
}

async function open({ definition: { path }, args }: PageCall, context: CallContext): Promise<void> {
	const { page, signal } = context.tab;
	const params = await valuesOf(args, "a parameter of open()", context);
	const address = isFunction(path) ? await context.callUser("path", () => path(...params)) : path;
	await page.goto(String(address), { signal });
}

/** The object of Playwright whose method the step calls */
async function targetOf(call: PageCall, context: CallContext): Promise<object> {
	const { page, expect } = context.tab;
	if (call.kind !== "check") return find(call, context);
	const checks: object = call.element === undefined ? expect(page) : expect(await find(call, context));
	return call.isNot ? Object(Reflect.get(checks, "not")) : checks;
}

/** The typed text of `fill()` and `pressSequentially()` is known only now, when it comes from a function */
export async function runCall(
	call: PageCall,
	context: CallContext,
	onValues: (values: readonly unknown[]) => void
): Promise<unknown> {
	if (call.kind === "open") return open(call, context);
	const { method = "" } = call;
	const values = await valuesOf(call.args, `a value of ${method}()`, context);
	onValues(values);
	const target = await targetOf(call, context);
	// Only now it is known whether the element is a password
	onValues(values);
	const run: unknown = Reflect.get(target, method);
	if (!isFunction(run)) throw context.unknownMethod(method);
	const result: unknown = await Reflect.apply(run, target, withSignal(method, values, context.tab.signal));
	const [text] = values;
	if (TYPING.has(method) && typeof text === "string" && text) await context.onTyped(target, text);
	return result;
}

/** Origin of an address of the web; undefined for about:blank and the error page of the browser */
export function originOf(page: Page): string | undefined {
	const url = URL.parse(page.url());
	return url && /^https?:$/.test(url.protocol) ? url.origin : undefined;
}
