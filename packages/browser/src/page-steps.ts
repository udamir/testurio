/**
 * The steps of a page. Each call becomes a step, and the chain goes on. Nothing here touches the browser.
 */

import type { RetryOptions, RetryPredicate } from "testurio";
import { isSecretField, PayloadHookBuilder, redactText } from "testurio/internal";
import { isOptions } from "./options-place.js";
import { elementOf, isFunction, PageCall, type PageParts } from "./page-call.js";

/** The same names as the type `NoStep` */
const NO_STEP =
	/^(?:evaluate.*|waitForFunction|elementHandle.*|all.*|normalize|highlight|hideHighlight|screenshot|is[A-Z].*|count|dragTo|type|ariaSnapshotJSON)$/;
/** The same names as the type `NoCheck` */
const NO_CHECK: ReadonlySet<string> = new Set(["toHaveScreenshot", "toMatchAriaSnapshot", "toHaveJSProperty"]);
/** Others ask for these to find out what an object is */
const NO_CALL: ReadonlySet<string> = new Set(["then", "catch", "finally", "toJSON"]);

export const MATCHERS = "a matcher of Playwright's expect()";
export const WAY_OUT = 't.use(browser).run("...", ({ page }) => ...) has everything of Playwright.';
export const ACTIONS =
	"an action of Playwright's Locator, but none of evaluate, waitForFunction, elementHandle, all, is..., count, screenshot, highlight, dragTo, type, ariaSnapshotJSON";

/** The step of a recorded call */
export class PageStep extends PayloadHookBuilder<unknown> {
	/** The matcher completes the step that expect() has made */
	describe(description: string): void {
		this.step.description = description;
	}

	retry(predicate: RetryPredicate<unknown>, timeoutOrOptions?: number | RetryOptions): this {
		return this.setRetry(predicate, timeoutOrOptions);
	}
}

/** What the steps need of the step builder */
export interface StepSink {
	add(description: string, call: PageCall): PageStep;
	argumentsOf(method: string): {
		invalid(argument: string, expected: string, received: unknown, hint?: string): Error;
	};
}

function show(value: unknown): string {
	if (isFunction(value)) return "...";
	return typeof value === "string" ? `"${value}"` : String(value);
}

/** row("P-1") */
function nameOf(ref: unknown): string {
	const { name, params } = elementOf(ref);
	return Array.isArray(ref) ? `${name}(${params.map(show).join(", ")})` : name;
}

/** @returns The steps, whose type is known to the caller only */
export function pageSteps(sink: StepSink, definition: PageParts): object {
	const { path, elements } = definition;

	const checkElement = (method: string, ref: unknown): void => {
		const { name } = elementOf(ref);
		if (Object.hasOwn(elements, name)) return;
		const known = Object.keys(elements).join(", ");
		throw sink.argumentsOf(method).invalid("element", `one of ${known}`, name);
	};
	const isSecret = (ref: unknown): boolean => ref !== undefined && isSecretField({}, elementOf(ref).name);

	const open = (...params: unknown[]): object => {
		const call = new PageCall("open", definition);
		call.args = params;
		sink.add(redactText(`open ${isFunction(path) ? params.map(show).join(", ") : path}`), call);
		return steps;
	};

	/** The step exists from expect() on: without a matcher it fails, instead of saying nothing */
	const expectStep = (ref: unknown) => {
		const call = new PageCall("check", definition, ref);
		const name = `expect ${ref === undefined ? "page" : nameOf(ref)}`;
		return { call, name, step: sink.add(name, call) };
	};
	const checks = (ref: unknown, first: { open?: ReturnType<typeof expectStep> }, isNot: boolean): object =>
		new Proxy(
			{},
			{
				get(_, method) {
					if (typeof method === "symbol" || NO_CALL.has(method)) return undefined;
					if (method === "not") return checks(ref, first, true);
					return (...args: unknown[]) => {
						const expected = NO_CHECK.has(method) ? "a matcher without files" : MATCHERS;
						// "toString" of every object is not one either
						if (NO_CHECK.has(method) || method in Object.prototype) {
							throw sink.argumentsOf("expect").invalid("matcher", expected, method, WAY_OUT);
						}
						const { call, name, step } = first.open ?? expectStep(ref);
						first.open = undefined;
						call.method = method;
						call.args = args;
						call.isNot = isNot;
						call.isSecret = isSecret(ref);
						const values = isSecret(ref)
							? "***"
							: args
									.filter((arg) => !isOptions(arg))
									.map(show)
									.join(", ");
						const words = [name, isNot && "not", method, args.length > 0 && values];
						step.describe(redactText(words.filter(Boolean).join(" ")));
						return steps;
					};
				},
			}
		);
	const expectOf = (...refs: unknown[]): object => {
		const [ref] = refs;
		if (refs.length > 0) checkElement("expect", ref);
		return checks(ref, { open: expectStep(ref) }, false);
	};

	const act =
		(method: string) =>
		(ref: unknown, ...args: unknown[]): object => {
			if (NO_STEP.test(method)) throw sink.argumentsOf("page").invalid("step", ACTIONS, method, WAY_OUT);
			checkElement(method, ref);
			const call = new PageCall("action", definition, ref);
			call.method = method;
			call.args = args;
			call.isSecret = isSecret(ref);
			return reading(sink.add(`${method} ${nameOf(ref)}`, call));
		};

	const own: Record<string, (...args: unknown[]) => object> = { expect: expectOf, ...(path !== undefined && { open }) };
	const stepOf = (method: string | symbol): unknown => {
		if (typeof method === "symbol" || NO_CALL.has(method)) return undefined;
		return Object.hasOwn(own, method) ? own[method] : act(method);
	};
	const steps: object = new Proxy({}, { get: (_, method) => stepOf(method) });

	/** At run time every action can be read, the types allow it where it makes sense */
	const reading = (step: PageStep): object => {
		const handlers: Record<string, (...args: Parameters<PageStep["retry"]>) => object> = {
			assert: (...args) => {
				Reflect.apply(step.assert, step, args);
				return self;
			},
			retry: (...args) => {
				step.retry(...args);
				return self;
			},
		};
		const self: object = new Proxy(
			{},
			{
				get: (_, method) =>
					typeof method === "string" && Object.hasOwn(handlers, method) ? handlers[method] : stepOf(method),
			}
		);
		return self;
	};
	return steps;
}
