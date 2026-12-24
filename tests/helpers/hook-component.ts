/**
 * The hook matching of BaseComponent without a protocol. A message is `{ type, payload }`.
 */

import type { Handler, ITestCaseContext, Step } from "testurio";
import { BaseComponent } from "testurio";
import {
	type Dispatch,
	type DispatchOptions,
	type HookDecision,
	type StepContext,
	typedMatcher,
} from "testurio/internal";

export interface TestMessage {
	type: string;
	payload: unknown;
}

export class HookComponent extends BaseComponent {
	/** `<step id>:<handler>:<payload>` for every handler that ran */
	readonly log: string[] = [];
	protected override readonly exclusiveHooks: boolean;

	constructor(name = "srv", exclusive = false) {
		super(name);
		this.exclusiveHooks = exclusive;
	}

	override get kind(): string {
		return "AsyncClient";
	}

	createStepBuilder(_context: ITestCaseContext): unknown {
		return {};
	}

	async executeStep(step: Step, context?: StepContext): Promise<void> {
		const hook = this.findHookByStepId(step.id);
		if (!hook) throw new Error(`No hook found for ${step.type}`);
		const payload = await this.awaitHook(hook, 20, context);
		await this.executeHandlers(step, payload);
	}

	/** Dispatch one message and run the hooks that take it */
	async receive(message: TestMessage, options?: DispatchOptions): Promise<HookDecision<unknown>> {
		return this.runHooks(this.dispatch(message, options), message.payload);
	}

	select(message: TestMessage, options?: DispatchOptions): Dispatch {
		return this.dispatch(message, options);
	}

	protected createHookMatcher(step: Step): (message: unknown) => boolean {
		const { messageType, matcher } = step.params as {
			messageType: string | ((type: string) => boolean);
			matcher?: (payload: unknown) => boolean;
		};
		const matches = (message: unknown): boolean => {
			const { type, payload } = message as TestMessage;
			const typeMatches = typeof messageType === "function" ? messageType(type) : messageType === type;
			return typeMatches && (!matcher || matcher(payload));
		};
		return typeof messageType === "function" ? matches : typedMatcher([messageType], matches);
	}

	protected async executeHandler(handler: Handler, step: Step, payload: unknown): Promise<unknown> {
		this.log.push(`${step.id}:${handler.type}:${JSON.stringify(payload)}`);
		const { run } = handler.params as { run?: (payload: unknown) => unknown };
		return run?.(payload);
	}

	protected async doStart(): Promise<void> {}
	protected async doStop(): Promise<void> {}
}

let stepNumber = 0;

export function hookStep(component: HookComponent, step: Partial<Step> & { messageType?: unknown } = {}): Step {
	const { messageType = "m", params, ...rest } = step;
	return {
		id: `s${++stepNumber}`,
		type: "onEvent",
		mode: "hook",
		component,
		testCaseId: "tc_a",
		handlers: [],
		...rest,
		params: { messageType, ...(params as object) },
	};
}

export function waitStep(component: HookComponent, step: Partial<Step> & { messageType?: unknown } = {}): Step {
	return hookStep(component, { type: "waitEvent", mode: "wait", ...step });
}

export function handler(type: string, run?: (payload: unknown) => unknown): Handler {
	return { type, params: { run } };
}
