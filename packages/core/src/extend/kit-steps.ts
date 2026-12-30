/** `make`, with which the module writes its steps, and the chains that the test gets */

import type { Component, ITestCaseContext } from "../components/base/base.types";
import { PayloadHookBuilder } from "../components/base/hook-builder";
import type { RetryOptions, RetryPredicate } from "../components/base/retry.types";
import type { Step } from "../components/base/step.types";
import { shownOperation } from "../components/base/wait-message";
import { createError } from "../errors/create-error";
import { describeValue } from "../errors/shorten";
import { generateId } from "../utils";
import type { SchemaLike, Validated } from "../validation";
import type { EventPart } from "./define";
import { CHAINS, entryName } from "./entry";
import type { ActionParams, AnyHookOptions } from "./kit-params";
import type { Life } from "./life";
import type {
	EventType,
	FromOf,
	HookOptions,
	HookSteps,
	ModuleContext,
	Outcome,
	ResultSteps,
	SchemaOption,
	SecretOption,
	StepMaker,
	StepOperation,
	StepRun,
	TimeLimit,
	WaitOptions,
} from "./types";

/** Of a hook or a wait */
class HookChain extends PayloadHookBuilder<unknown> {
	constructor(
		step: Step,
		private readonly event: EventPart
	) {
		super(step);
	}
	transform(...args: [string, (value: never) => unknown]): this {
		return this.addFunction("transform", args);
	}
	delay(...args: [string, number]): this {
		return this.addDelay(args);
	}
	validate(schema?: SchemaLike): this {
		return this.addValidation(schema, this.event.operation ?? this.event.kind, this.event.kind);
	}
	drop(): void {
		this.addHandler({ type: "drop", params: {} });
	}
	/** Typed as void: a further call is a compile error, and in JavaScript an error that says so */
	decide(handler: unknown): this {
		return this.addHandler({ type: entryName(), answers: true, params: { handler } });
	}
}
/** Of a call() */
class ResultChain extends PayloadHookBuilder<unknown> {
	retry(predicate: RetryPredicate<unknown>, options?: number | RetryOptions): this {
		return this.setRetry(predicate, options);
	}
}
for (const { prototype } of [HookChain, ResultChain]) CHAINS.add(prototype);

/** For JavaScript */
function checkFunction({ kind, name }: Component, value: unknown, method: string, argument: string): void {
	if (typeof value !== "function")
		throw createError("ERR_INVALID_ARGUMENT", {
			method,
			owner: `${kind} "${name}"`,
			argument,
			expected: "a function",
			received: describeValue(value),
		});
}

const linkOf = (params: object): string | undefined =>
	"linkId" in params && typeof params.linkId === "string" ? params.linkId : undefined;

interface Maker {
	component: Component;
	context: ITestCaseContext;
	life: Life;
	/** The event that a module has given, or an error */
	eventOf(given: unknown, method: string): EventPart;
}

export function stepMaker({ component, context, life, eventOf }: Maker): StepMaker<unknown, unknown> {
	const { testCaseId, testCaseName } = context;
	const add = (mode: Step["mode"], operation: StepOperation | undefined, params: object): Step => {
		const type = entryName();
		const read = () => (typeof operation === "function" ? operation() : operation);
		Object.defineProperty(params, "messageType", { get: read, enumerable: true });
		const step: Step = {
			id: generateId("step_"),
			type,
			component,
			params,
			handlers: [],
			mode,
			testCaseId,
			testCaseName,
		};
		Object.defineProperty(step, "description", {
			enumerable: true,
			get: () => {
				const name = shownOperation(step) ?? linkOf(params);
				return name === undefined ? undefined : `${type} ${name}`;
			},
		});
		life.steps.push(step);
		context.registerStep(step);
		return step;
	};
	const listen = (mode: "hook" | "wait", given: unknown, options: AnyHookOptions = {}): object => {
		const { as, from, strictOrder, matcher, label } = options;
		const event = eventOf(given, mode === "hook" ? "on" : "wait");
		const linkId = as ?? (typeof from === "string" ? from : undefined);
		// Without a name of its own, that of the thing that it is about
		const shown = [event.operation, label].filter(Boolean).join(": ") || linkId;
		// With `is` it is not for all messages of its name, just as with a matcher
		const chain = new HookChain(
			add(mode, event.operation, {
				event,
				options,
				kind: event.kind,
				strictOrder,
				matcher: matcher ?? event.is,
				linkId,
				label: shown,
			}),
			event
		);
		return Object.assign(
			chain,
			options.methods?.({
				answer: (make: unknown) => {
					checkFunction(component, make, entryName(), "answer");
					return chain.decide(make);
				},
			})
		);
	};
	type Run = ActionParams["run"];
	const act = (method: string, operation: StepOperation | undefined, params: ActionParams): Step => {
		checkFunction(component, params.run, method, "run");
		return add("action", operation, params);
	};

	// The compiler checks the first form for the module. The second one is for the engine, which knows no types of a module
	function on<T, A, From extends object, Own extends object = object>(
		event: EventType<T, A, From>,
		options?: HookOptions<T, A, From, Own>
	): HookSteps<T, Own, object>;
	function on(event: unknown, options?: AnyHookOptions): object {
		return listen("hook", event, options);
	}
	function wait<T, A, From extends object, Own extends object = object>(
		event: EventType<T, A, From>,
		options?: HookOptions<T, A, From, Own> & WaitOptions
	): HookSteps<T, Own, TimeLimit>;
	function wait(event: unknown, options?: AnyHookOptions): object {
		return listen("wait", event, options);
	}
	function call<T, V extends SchemaLike>(
		operation: StepOperation,
		run: Run,
		options: SchemaOption<V>
	): ResultSteps<Validated<T, V>>;
	function call<T>(
		operation: StepOperation,
		run: (run: StepRun<unknown, unknown>) => T | Promise<T>,
		options?: SecretOption
	): ResultSteps<T>;
	function call(
		operation: StepOperation,
		run: Run,
		{ secret, schema }: SecretOption & { schema?: SchemaLike } = {}
	): object {
		return new ResultChain(act("call", operation, { run, hasResult: true, secret, schema }));
	}
	return {
		testCase: life.testCase,
		action: (...args: [StepOperation, Run, SecretOption?] | [Run]) => {
			const [operation, run, options] = args.length === 1 ? [undefined, args[0]] : args;
			act("action", operation, { run, hasResult: false, secret: options?.secret });
		},
		check: (operation, run, { secret } = {}) => {
			act("check", operation, { run, hasResult: false, secret }).checks = true;
		},
		call,
		on,
		wait,
	};
}

/** emit() for the module */
export function emitOf(
	send: (event: unknown, message: unknown, from?: object) => Promise<Outcome<unknown, unknown>>
): ModuleContext["emit"] {
	function emit<T, A, From extends object>(
		event: EventType<T, A, From>,
		message: NoInfer<T>,
		...from: FromOf<From>
	): Promise<Outcome<T, A>>;
	async function emit(event: unknown, message: unknown, from?: object): Promise<Outcome<unknown, unknown>> {
		return send(event, message, from);
	}
	return emit;
}

/** from() for a step of the module */
export function fromOf(get: (event: unknown, name: string) => Promise<object>): StepRun<unknown, unknown>["from"] {
	function from<T, A, From extends object>(event: EventType<T, A, From>, name: string): Promise<From>;
	function from(event: unknown, name: string): Promise<object> {
		return get(event, name);
	}
	return from;
}
