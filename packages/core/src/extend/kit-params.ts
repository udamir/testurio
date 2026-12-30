/** What a step and a message of a component of the kit hold */

import type { RetryPolicy } from "../components/base/retry.types";
import type { Step } from "../components/base/step.types";
import { stepOperation } from "../components/base/wait-message";
import { isObject } from "../errors/checks";
import { isSecretField } from "../errors/redact";
import { describeValue } from "../errors/shorten";
import type { SchemaLike } from "../validation";
import { type EventPart, isEvent } from "./define";
import type { HookOptions, StepRun, WaitOptions } from "./types";

/** An event on its way to the hooks */
export interface Sent {
	type: string;
	payload: unknown;
	event: EventPart;
	from?: object;
}
export interface ActionParams {
	run: (run: StepRun<unknown, unknown>) => unknown;
	hasResult: boolean;
	secret?: boolean;
	retry?: RetryPolicy<unknown>;
	timeout?: number;
	schema?: SchemaLike;
}
export type AnyHookOptions = HookOptions<unknown, unknown, object, object> & WaitOptions;
export interface HookParams {
	event: EventPart;
	options: AnyHookOptions;
	timeout?: number;
}

// ─── What is what ───

// The other fields are not looked at: only `make` makes such steps, always with all of them
const isListening = (params: unknown): params is HookParams =>
	isObject(params) && isEvent(params.event) && isObject(params.options);
const isActing = (params: unknown): params is ActionParams => isObject(params) && typeof params.run === "function";
export const isSent = (message: unknown): message is Sent =>
	hasPayload(message) && "event" in message && isEvent(message.event);
/** What runs through the handlers: a message, or the result of an action */
export const hasPayload = (value: unknown): value is { payload: unknown } => isObject(value) && "payload" in value;
/** Its arguments cannot be seen when the test runs */
export const isUserFunction = (value: unknown): value is (payload: unknown) => unknown => typeof value === "function";
/** The value, when it is of this kind */
export function known<T>(value: unknown, is: (value: unknown) => value is T): T {
	if (is(value)) return value;
	throw new TypeError(`testurio/extend: not made by this component: ${describeValue(value)}`);
}

export const listening = ({ params }: Step): HookParams => known(params, isListening);
export const acting = ({ params }: Step): ActionParams => known(params, isActing);

/** Of an action with a name like "password", when it does not say it */
export function isSecretStep(step: Step): boolean {
	if (step.mode !== "action") return listening(step).event.options.secret === true;
	return acting(step).secret ?? isSecretField({}, stepOperation(step) ?? "");
}
