/**
 * A component without a protocol that writes down what the scenario does with it.
 */

import type { Lifetime } from "testurio";
import {
	BaseComponent,
	BaseStepBuilder,
	type ComponentAddresses,
	type ComponentRole,
	type Handler,
	type Hook,
	type ITestCaseContext,
	type Step,
	type StepContext,
} from "testurio/internal";

type Work = (context: { signal?: AbortSignal }) => unknown;

export interface ProbeOptions {
	/** Gets `<name> started`, `<name> stopped`, and the names of the actions */
	log?: string[];
	role?: ComponentRole;
	lifetime?: Lifetime;
	onStart?: () => unknown;
	onStop?: () => unknown;
	/** Called when a further scenario takes a kept one */
	onResume?: () => unknown;
	/** Called when a hook is registered */
	onHook?: () => unknown;
	resources?: object[];
	addresses?: ComponentAddresses;
}

export class ProbeSteps extends BaseStepBuilder {
	/** A step that calls `work` */
	run(description: string, work: Work = () => undefined): void {
		this.registerStep({ type: "run", description, params: { work }, handlers: [], mode: "action" });
	}

	/** A hook for `messageType`. `receive()` of the component calls the function. */
	on(messageType: string, handler: (payload: unknown) => unknown = () => undefined): void {
		const handlers = [{ type: "handle", params: { handler } }];
		this.registerStep({ type: "on", params: { messageType }, handlers, mode: "hook" });
	}

	wait(messageType: string, timeout = 5000): void {
		this.registerStep({ type: "wait", params: { messageType, timeout }, handlers: [], mode: "wait" });
	}
}

export class Probe extends BaseComponent<ProbeSteps> {
	override readonly role?: ComponentRole;
	override readonly lifetime?: Lifetime;
	readonly log: string[];

	constructor(
		name: string,
		private readonly options: ProbeOptions = {}
	) {
		super(name);
		this.role = options.role ?? "server";
		this.lifetime = options.lifetime;
		this.log = options.log ?? [];
	}

	createStepBuilder(context: ITestCaseContext): ProbeSteps {
		return new ProbeSteps(context, this);
	}

	getResources(): readonly object[] {
		return this.options.resources ?? [];
	}

	getAddresses(): ComponentAddresses {
		return this.options.addresses ?? {};
	}

	/** An error outside of the steps, of one test case or of all */
	report(error: Error, testCaseId?: string): void {
		this.trackUnhandledError(error, testCaseId);
	}

	async receive(type: string, payload?: unknown, testCaseId?: string): Promise<void> {
		await this.runHooks(this.dispatch({ type, payload }, { testCaseId }), payload);
	}

	override async registerHook(step: Step): Promise<Hook> {
		await this.options.onHook?.();
		return super.registerHook(step, step.mode === "wait");
	}

	async executeStep(step: Step, context: StepContext = {}): Promise<void> {
		if (step.mode === "action") {
			const { work } = step.params as { work: Work };
			this.log.push(step.description ?? step.type);
			await work({ signal: context.signal });
		} else if (step.mode === "wait") {
			const hook = this.findHookByStepId(step.id);
			const { timeout } = step.params as { timeout: number };
			if (hook) await this.awaitHook(hook, timeout, context);
		}
	}

	protected createHookMatcher(step: Step): (message: unknown) => boolean {
		const { messageType } = step.params as { messageType: string };
		return (message) => (message as { type: string }).type === messageType;
	}

	protected async executeHandler(handler: Handler, _step: Step, payload: unknown): Promise<unknown> {
		const { handler: call } = handler.params as { handler: (payload: unknown) => unknown };
		return call(payload);
	}

	protected async doStart(): Promise<void> {
		await this.options.onStart?.();
		this.log.push(`${this.name} started`);
	}

	async resume(): Promise<void> {
		await this.options.onResume?.();
	}

	protected async doStop(): Promise<void> {
		await this.options.onStop?.();
		this.log.push(`${this.name} stopped`);
		await this.clearHooks();
	}
}
