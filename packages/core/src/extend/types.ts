/**
 * The public types of `testurio/extend`, and how to use them.
 *
 * - `event(kind, options)`: something that hooks and waits are made for: a request, a line, a mail
 * - `defineComponent(definition)`: a new component, or a replacement of a built-in one
 * - `withSteps(component, more)`: more steps on any component, for example `login()`
 * - `moduleError(code, text, { fix, cause })`: an error with a code of the module, "mail/NO_BOX". `fix` tells what to do
 * - `timeLimit(ms)`: for the time limit of a library: `ms`, or undefined while a debugger is attached
 * - `isSecretField(object, name)`: whether this field of the object holds a secret: "password", "token", those of
 *   `secrets`. `key` is one only beside `cert` or `ca`, so pass `{}` when there is no object
 *
 * A complete module. `listen()` is the code that it is about, and `Mail` is what tests see:
 *
 * ```ts
 * import { defineComponent, event } from "testurio/extend";
 *
 * const mail = event<Mail>("mail");                                  // once for the file, not in steps()
 *
 * export const mailServer = (name: string, port = 0) =>
 *   defineComponent({
 *     kind: "MailServer",                                            // in messages: MailServer "inbox"
 *     name,
 *     role: "server",
 *     start: ({ emit, fail }) => listen(port, (received) => { emit(mail, received).catch(fail); }),
 *     stop: (server) => server.close(),
 *     expose: (state) => ({ get port() { return state().port; } }),
 *     steps: (make) => ({
 *       clear: () => make.action(({ state }) => state.clear()),      // does something
 *       count: () => make.call("mails", ({ state }) => state.count()), // has a result that the test can check
 *       onMail: () => make.on(mail),                                 // for every mail
 *       waitMail: (to: string) => make.wait(mail, { matcher: (one) => one.to === to }), // for one mail
 *     }),
 *   });
 *
 * // In a test. `t` is the builder of a test case
 * t.use(shop).request("buy", { … });
 * t.use(inbox).waitMail("ann@example.com").assert("has a link", (one) => one.text.includes("http"));
 * t.use(inbox).count().assert("one mail", (n) => n === 1);
 * ```
 *
 * A wrapper over an API, to check that an integration works. `Sent` is a schema of zod, or an object with a function
 * `parse(data: unknown): asserts data is Mail`:
 *
 * ```ts
 * steps: (make) => ({
 *   send: (draft: Draft) => make.call(draft.to, async ({ signal }) => {
 *     const answer = await fetch(`${url}/mails`, { method: "POST", body: JSON.stringify(draft), signal });
 *     if (!answer.ok) throw moduleError("mail-api/REFUSED", `the service answered ${answer.status}`);
 *     return answer.json();
 *   }, { schema: Sent }),
 * }),
 * ```
 *
 * The order of the calls. What a module does not define is left out:
 *
 * ```
 * scenario    start, hooksReady for init(), steps of init()
 * test case   hooksReady, steps, testCaseFailed (directly after the failure), steps of after(), stepsEnded, testCase.close
 * scenario    steps of stop(), testCase.close for the part of init() and stop(), stop
 * ```
 *
 * `steps()` is called before these, once for each test case and once each for init() and stop(). `testCase.open` is
 * called when a step uses `own()` for the first time.
 *
 * Rules:
 * 1. Write `start` and `testCase` before `steps`: TypeScript finds the types in this order.
 * 2. In `start`, ask for everything that can fail before you open a port. When it throws, nobody calls `stop`.
 * 3. Throw your own errors in a step, and give those of events, timers and streams to `fail()`. `emit(…).catch(fail)` is
 *    right when nobody waits for the outcome: a failure of the test in a hook is not told twice. When a step starts work
 *    that ends by itself, and no step waits for it, give it to `track()`.
 * 4. A method of `steps` makes its steps when it is called. It returns what the test may write next: what `make` gives,
 *    an own object, the steps themselves for a chain, or nothing.
 * 5. `expose`, `steps`, `schema` and `addresses` answer at once, all other functions may return a promise.
 * 6. Hooks and waits work from the start of the test case, before its first step. So a wait takes a message that came
 *    before its step, and an answer on a wait is given like that of a hook.
 * 7. What came before a test case, for example the lines of a process at its start, does not reach its hooks and waits.
 *    Keep an own log in `state`, and read it with `call()` and `retry()`.
 * 8. `secret: true` hides a whole value, a name in `secrets` one field of every value. Neither hides the name of a step
 *    or a text that the module writes: no secret may be in them.
 */
import type {
	ComponentAddresses,
	ComponentRole,
	Lifetime,
	Component as RunningComponent,
} from "../components/base/base.types";
import type { AssertPredicate, DescribedArguments } from "../components/base/hook-builder";
import type { RetryOptions, RetryPredicate } from "../components/base/retry.types";
import type { StepMetadata, ValueOrFactory } from "../components/base/step.types";
import type { ModuleCode } from "../errors/catalogue";
import type { ResultAttachment } from "../execution/execution.types";
import type { Accepted, SchemaLike, Validated } from "../validation";

type Awaitable<T> = T | Promise<T>;

// ─── Events ───

/** What holds for all events of a kind */
export interface EventOptions {
	/** Never show its messages: not in errors, records or reports. Default false */
	secret?: boolean;
}
/**
 * Something that happens in a module, and what hooks and waits can be made for. Two events are the same when they
 * come from the same event().
 * T: what tests see. A: what a hook may answer. From: where it comes from, for example a connection.
 */
export interface EventType<T, A = never, From extends object = object> {
	/** The noun of messages: waited for request "buy". Each kind needs its own text in a component */
	readonly kind: string;
	/** Its name in tests: an operation, a topic, a type of message */
	readonly operation?: string;
	/**
	 * This event under one name. U is what the module knows about its message then. `is` recognises it when the name is
	 * not in the message. Default: the names are equal. An event with a name is only for hooks and waits of that name, so
	 * take it for operations, topics and types. For a text that only messages show there is `label`
	 */
	of<U extends T = T, B extends A = A>(
		operation: string,
		is?: (from: From, operation: string) => boolean
	): EventType<U, B, From>;
	/** Only for the compiler */
	readonly types?: { message: T; answer: A; from: From };
}

/**
 * What the hooks have decided. Every hook that matches gets the event, those of the test case before those of init().
 * The first one with an answer or a drop() decides, and where the role is not "server" also the first with a transform().
 * A module that cannot stop or change an event, for example a line of a log, ignores `drop` and `message`.
 */
export type Outcome<T, A> = (
	| { kind: "answer"; answer: A }
	/** The event ends here: do not send it on */
	| { kind: "drop" }
	/** Nobody has answered. Goes on as `message`, which a transform() may have changed. `isTaken`: a hook or a wait got it */
	| { kind: "pass"; message: T; isTaken: boolean }
) & {
	/** A check or function of a hook or wait has failed, and not of the one that decides. The test knows it. For a module
	 *  that confirms what the test has taken, for example a message of a queue */
	hasFailed: boolean;
};

/** Where an event comes from is needed as soon as its type names it */
export type FromOf<From extends object> = object extends From ? [from?: From] : [from: From];

// ─── What a module can do ───

/** In start(), in testCase.open() and in every step */
export interface ModuleContext {
	/** Give an event to the hooks and waits, and wait until they are done. Throws when the function that decides has failed;
	 *  the test knows that error then. An event of open() or of a step is for its own test case, one of start() for each */
	emit<T, A, From extends object>(
		event: EventType<T, A, From>,
		message: NoInfer<T>,
		...from: FromOf<From>
	): Promise<Outcome<T, A>>;
	/** Nothing more will come: end the waits for this event, or all that are tied to `from`, with the error. The test case
	 *  goes on, so it is for one event or one sender. When everything is over, fail() alone is enough */
	reject(error: Error, which: { event: AnyEvent; from?: object } | { event?: AnyEvent; from: object }): void;
	/** Does not fail the test, unless it has `failOnWarnings` */
	warn(code: ModuleCode, message: string): void;
	/**
	 * An error outside of the steps. Fails the test case, and ends all its waits of this component with the error. That of
	 * start() is for each test case that runs. After the end it is a warning of the run
	 */
	fail(error: unknown): void;
	/**
	 * Work that a step has started and that no step waits for, for example a request whose answer nobody checks. The test
	 * case waits for it at its end, up to one second. A rejection is told as by fail(), once also when fail() has got the
	 * same error. Work that has not ended then is a warning, and `signal` ends it. When the step itself fails, `signal`
	 * ends the work at once. What the work throws after that is a warning, but not an AbortError or the reason of `signal`.
	 * Not for a loop that reads until the end: `read().catch(fail)`. In init() and stop() the step itself waits, up to one
	 * second as well. Nobody waits for work of start()
	 */
	track(work: Promise<unknown>): void;
	/** Aborted when the test case ends or the component stops, and in a step also when the step fails */
	readonly signal: AbortSignal;
	/** Undefined in start(), init() and stop() */
	readonly testCase?: TestCaseRef;
}
type AnyEvent = Pick<EventType<unknown>, "kind" | "operation">;
export interface TestCaseRef {
	readonly id: string;
	readonly name: string;
}

/** What the function of a step gets */
export interface StepRun<S, O> extends ModuleContext {
	/** What start() has returned */
	readonly state: S;
	/** The part of this test case, opened at its first use. Rejects after the end of the test case */
	own(): Promise<O>;
	/** What a hook has named with `as`. Waits until it is there */
	from<T, A, From extends object>(event: EventType<T, A, From>, name: string): Promise<From>;
	/** The value itself, or what the function of the test returns now */
	value<T>(value: ValueOrFactory<T>): Promise<T>;
	/** What reports show of this step: `{ request, response, message, payload }`, each one optional and of any type. `call()`
	 *  records its result as `response`, and hooks and waits their `message` */
	record(data: StepMetadata): void;
	/**
	 * A file for the reports: `{ name: "Log", contentType: "text/plain", path }` with an absolute `path`. It has to be there until the end of the run. Kept when the step
	 * fails, and possible until the test case ends. When a call() is repeated, only the files of its last time count. In
	 * the result they come first, in the order of the steps. No test case shows a file of stop(), or of an init() that has
	 * not failed: a warning of the run says where it is
	 */
	attach(file: ResultAttachment): void;
}

// ─── What a step gives to the test ───

/** 1 when one value can be both, never when it cannot. Compares only the fields that both name */
type Meet<T, I> = T extends I
	? 1
	: I extends T
		? 1
		: T extends object
			? I extends object
				? Agree<T, I>
				: never
			: never;
type Agree<T, I> = false extends {
	[K in keyof T & keyof I]: [Meet<T[K], I[K]>] extends [never] ? false : true;
}[keyof T & keyof I]
	? never
	: 1;
/** A schema for something else is a compile error, when the schema says what it accepts */
type Fits<T, I> = unknown extends I
	? unknown
	: [Meet<T, I>] extends [never]
		? { "the schema is for something else": I }
		: unknown;

/**
 * Of a hook or wait. The message goes on when the test has seen it, so what goes on is a whole message of the module:
 * Wire. T is what the next function gets
 */
export interface MessageSteps<T, Own, Limit, Wire = T> {
	assert(...args: DescribedArguments<AssertPredicate<T>>): this;
	delay(...args: DescribedArguments<number | (() => number)>): this;
	/** Another message goes on, a whole one of the module */
	transform(...args: DescribedArguments<(message: T) => Awaitable<Wire>>): HookSteps<Wire, Own, Limit>;
	/** With the schema of the module */
	validate(): this;
	/** Only checks, the message stays as it is. The chain has the type that the schema accepts */
	validate<S extends SchemaLike>(schema: S & Fits<T, Accepted<S>>): HookSteps<Validated<T, S>, Own, Limit, Wire>;
	/** In a generic module, where the type of the message is not known yet */
	validate(schema: SchemaLike<T>): this;
	/** The message ends here. Nothing can follow in the chain */
	drop(): void;
}
export interface TimeLimit {
	timeout(ms: number): this;
}

/** Of an action with a value */
export interface ResultSteps<T> extends TimeLimit {
	assert(...args: DescribedArguments<AssertPredicate<T>>): this;
	/** Do it again while the function returns true */
	retry<Again extends T>(
		predicate: (value: T) => value is Again,
		options?: number | RetryOptions
	): ResultSteps<Exclude<T, Again>>;
	retry(predicate: RetryPredicate<T>, options?: number | RetryOptions): this;
}

/** For the methods of a module that decide about an event */
export interface Decide<T, A> {
	/**
	 * The answer to the event. Nothing can follow in the chain. As a method of the chain, `{ mockResponse: answer }`, it
	 * gets the message with the type that validate() has given it. In a method around it, name the chain with C:
	 *
	 * ```ts
	 * mockResponse<C>(this: C, reply: (request: MessageOf<C> & Request) => Reply): void { answer<C>((request) => check(reply(request))); }
	 * ```
	 */
	// biome-ignore lint/suspicious/noConfusingVoidType: `this` of a call without an object
	answer<C>(this: C | void, make: (message: MessageOf<C> & T) => Awaitable<A>): void;
}
/** The message that the functions of a chain get now, for methods of a module */
export type MessageOf<Chain> = Chain extends { assert(...args: DescribedArguments<AssertPredicate<infer M>>): unknown }
	? M
	: unknown;

export interface HookOptions<T, A, From extends object, Own extends object> {
	/** Which messages the hook takes. Gets the message as it came. One that throws takes nothing, and fails the test case */
	matcher?: (message: T) => boolean;
	/** Only events from this one: the name that `as` gave, or the thing itself */
	from?: string | From;
	/** Give the thing that it comes from a name in this test case, for `from` of other hooks and for from() in a step */
	as?: string;
	/** For the names of the step and its messages only, for example what `matcher` looks for: waitMail("ann@example.com").
	 *  It chooses nothing. After the name of the event when that has one: waitRequest("buy: two books") */
	label?: string;
	/** Methods of the chain that decide, for example mockResponse() */
	methods?: (hook: Decide<T, A>) => Own;
}
export interface WaitOptions {
	/** The message has to come after the step has begun. Default false: one that came before counts as well */
	strictOrder?: boolean;
}
export type HookSteps<T, Own, Limit, Wire = T> = MessageSteps<T, Own, Limit, Wire> & Own & Limit;

/** A name for messages and reports, or a function when it is known only later */
export type StepOperation = string | (() => string);

export interface SecretOption {
	/**
	 * Never show the value: not in failed checks, records or reports. The name of the step is always shown, and so is the
	 * text of an error that the module throws itself, but not its cause. Default: true for an operation like "password", or one in
	 * `secrets` of the component
	 */
	secret?: boolean;
}
export interface SchemaOption<V extends SchemaLike> extends SecretOption {
	/**
	 * Checks each result and changes nothing: the test gets the value of `run`, with the type that the schema accepts. Another form fails the step at once with
	 * ERR_VALIDATION, also with retry(), because waiting does not change it. For "not there yet" throw an error, or
	 * allow it in the schema. `parse()` may return a promise
	 */
	schema: V;
}

/** Makes the steps. The name of a step is the method that the test calls */
export interface StepMaker<S, O> {
	/** Undefined in init() and stop() */
	readonly testCase?: TestCaseRef;
	/** Do something */
	action(run: (run: StepRun<S, O>) => unknown): void;
	action(operation: StepOperation, run: (run: StepRun<S, O>) => unknown, options?: SecretOption): void;
	/** As action(), and it can fail because of what the system answers: the test case has checked something */
	check(operation: StepOperation, run: (run: StepRun<S, O>) => unknown, options?: SecretOption): void;
	/** Do something with a result that the test can check, and get again. With a `schema`, `run` may return anything */
	call<T, V extends SchemaLike>(
		operation: StepOperation,
		run: (run: StepRun<S, O>) => Awaitable<T>,
		options: SchemaOption<V>
	): ResultSteps<Validated<T, V>>;
	call<T>(operation: StepOperation, run: (run: StepRun<S, O>) => Awaitable<T>, options?: SecretOption): ResultSteps<T>;
	/** For every such event, whenever it comes */
	on<T, A, From extends object, Own extends object = object>(
		event: EventType<T, A, From>,
		options?: HookOptions<T, A, From, Own>
	): HookSteps<T, Own, object>;
	/** The step ends when one such event has come */
	wait<T, A, From extends object, Own extends object = object>(
		event: EventType<T, A, From>,
		options?: HookOptions<T, A, From, Own> & WaitOptions
	): HookSteps<T, Own, TimeLimit>;
}

// ─── Definition of a component ───

/** What a module can add to the result, until the function that got it has ended. A step can do it as well, see StepRun */
export interface Finding {
	warn(code: ModuleCode, message: string): void;
	/** A file for the reports, its `path` is absolute */
	attach(file: ResultAttachment): void;
}
export interface FailedTestCase extends Finding {
	readonly testCase: TestCaseRef;
}

/** Names that a component has already. With `object`, or a type without one of them would be refused */
export type FreeNames = object & { readonly name?: never; readonly kind?: never };

export interface ComponentDefinition<S, O, Steps, Exposed extends FreeNames = object> {
	/** Name of the kind in messages: Server */
	kind: string;
	name: string;
	/** Order of the start: resource, server, proxy, client. The stop is the other way round. For server and proxy a
	 *  message belongs to one test case, the one with a hook or wait that takes it. When two have one, both fail. In a server only an answer or a drop() decides, elsewhere a transform() too.
	 *  A module with a target is a proxy. Default "client" */
	role?: ComponentRole;
	/** Default "scenario" */
	lifetime?: Lifetime;
	/** Names of fields whose values are never shown, beside password, token and the like. They hold from the call of
	 *  defineComponent() on, and in the texts, records and reports of all components. In what a module throws or gives to
	 *  fail(), track() or reject() they are hidden too, also in its cause: the test gets a copy of the error, with other objects in the place of
	 *  those that hold a secret. The error of the module stays as it is */
	secrets?: readonly string[];
	/**
	 * Adapters or clients that other components may use as well. Each is closed once, by its `dispose()`, after all
	 * components of the scenario have stopped. With a `lifetime` of "file" or "run" this is when the component stops, and
	 * not after each scenario. Two components with different lifetimes cannot share one, nor two scenarios
	 * that run at once. One with an `init()` is not closed here: it belongs to the start() and stop() of the component
	 */
	resources?: readonly object[];
	/** Write it first: its result is `state` in all functions below. Without it `state` is undefined */
	start?(context: ModuleContext): Awaitable<S>;
	/** Not called when start() has failed. For a warning keep the context of start() in the state */
	stop?(state: S): unknown;
	/** Another scenario begins to use a component that was kept: `lifetime` is "file" or "run" */
	resume?(state: S): unknown;
	/** The part that each test case has for itself: a connection, a process, a folder. init() and stop() have one together */
	testCase?: {
		/** At the first own(), so a test case that needs no part opens none */
		open(context: ModuleContext & { readonly state: S }): Awaitable<O>;
		/**
		 * Once for each part that was opened, also after a failure: at the end of its test case, and for that of init() at
		 * the end of the scenario. When a step has closed something of it before, it must find nothing left to close
		 */
		close?(own: O, state: S): unknown;
	};
	/** What `t.use(component)` gives to the test. Called once for each test case: its variables belong to this test case */
	steps(make: StepMaker<S, O>): Steps;
	/** Schema of an event. It is checked before the hooks run, and validate() without a schema uses it */
	schema?(event: { kind: string; operation: string }): SchemaLike | undefined;
	/** Properties of the component, for example a getter for its address. Not `name` or `kind`. `state()` throws before the
	 *  start and after the stop. For what each test case has for itself give a function: `folderOf: (testCaseId) => …` */
	expose?(state: () => S): Exposed;
	/** For messages, for example when a port is in use: `{ listen, target }`, each one an address with host and port */
	addresses?(state: S | undefined): ComponentAddresses;
	/**
	 * All hooks of a test case are known and no action has run. `operations`: of its hooks and waits. The place to
	 * subscribe, or to offer again what is there since before, for example an open connection: use the `emit` of
	 * testCase.open for it, so that it is for this test case only
	 */
	hooksReady?(ready: { state: S; own(): Promise<O>; operations: readonly string[] }): unknown;
	/** Directly after the failure and before after(): the place for a picture or a log. Also after a time limit,
	 *  but not when the run was cancelled (Ctrl+C). An error is a warning. `own` is undefined when no step has opened it */
	testCaseFailed?(failed: FailedTestCase & { state: S; own: O | undefined }): unknown;
	/**
	 * All steps of a test case have ended, also those of after(), and its part is still open: the place to look for what
	 * is left, for example a mail that nobody has read. Not when the run was cancelled (Ctrl+C). An error is a warning
	 */
	stepsEnded?(ended: FailedTestCase & { state: S; own: O | undefined; failed: boolean }): unknown;
}
/** What the engine knows of it */
export type AnyDefinition = ComponentDefinition<unknown, unknown, unknown, object>;

/** The components of testurio, and those of defineComponent() */
export interface Component<Steps = unknown> {
	readonly name: string;
	readonly kind: string;
	/** Of testurio */
	readonly "~testurio": { readonly contract: number; readonly steps?: Steps };
}

/** What a scenario and test.use() take. The second: an object written for `testurio/internal`, which works as before */
export type GivenComponent<Steps = unknown> = Component<Steps> | RunningComponent<Steps>;
