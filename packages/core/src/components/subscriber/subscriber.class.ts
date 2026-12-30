/**
 * Subscriber Component
 *
 * Receives messages of message queue topics. Every test case has a subscriber adapter of its own,
 * so its messages, adapter errors and lost connections reach only this test case.
 */

import type { Codec } from "../../codecs";
import { defaultJsonCodec } from "../../codecs";
import { checkBoolean, checkCodec, checkTopicSchemas, isObject } from "../../errors/checks";
import { createError, createWarning, type TestWarning } from "../../errors/create-error";
import { describeValue } from "../../errors/shorten";
import { ValidationError } from "../../errors/testurio-error";
import { patience, withLimit } from "../../execution/time-limit";
import type { MQValidationOptions } from "../../protocols/base";
import { toError } from "../../utils";
import type { SchemaLike } from "../../validation";
import { BaseComponent } from "../base/base.component";
import type { ITestCaseContext } from "../base/base.types";
import { stampMetadata } from "../base/base.utils";
import { checkComponentOptions, queueAdapterCheck, switchesCheck } from "../base/component-options";
import type { StepContext } from "../base/dispatch.types";
import type { Hook } from "../base/hook.types";
import { typedMatcher } from "../base/hook-index";
import { validatePayload } from "../base/payload-validation";
import type { Handler, Step } from "../base/step.types";
import { stepLabel } from "../base/wait-message";
import type {
	DefaultTopics,
	IMQAdapter,
	IMQSubscriberAdapter,
	TopicSchemas,
	Topics,
	UnknownSubscriberAdapter,
} from "../mq.base";
import { queueError } from "../mq.base/queue-error";
import { SubscriberStepBuilder } from "./subscriber.step-builder";

/** The options of a Subscriber but its schema */
interface CommonOptions<A> {
	/**
	 * Message queue adapter, for example `KafkaAdapter`. It creates a subscriber for each test case.
	 */
	adapter: A;
	/**
	 * Codec for message deserialization.
	 * Defaults to JSON codec.
	 */
	codec?: Codec;
	/** Control auto-validation behavior */
	validation?: MQValidationOptions;
	/**
	 * Whether to subscribe to the topics of the `onMessage` / `waitMessage` / `waitMessageFrom`
	 * hooks of a test case before its first step.
	 *
	 * - `true` (default): one `adapter.subscribe` call for all topics of the test case.
	 * - `false`: the test must call `subscribe()` itself.
	 */
	autoSubscribe?: boolean;
}

export interface SubscriberOptions<T = DefaultTopics, A = UnknownSubscriberAdapter> extends CommonOptions<A> {
	/** Schemas of the payloads by topic. An invalid message fails the wait for its topic. */
	schema?: TopicSchemas<T>;
}

/** With schemas that give the topics their types */
export interface SubscriberSchemaOptions<S, A> extends CommonOptions<A> {
	schema: S;
}

/** What belongs to one test case */
interface TestCaseSubscription {
	adapter: IMQSubscriberAdapter;
	topics: Set<string>;
	/** Every name that was subscribed, also when it is not any more */
	named: Set<string>;
	/** Calls of subscribe() and unsubscribe() that have not ended. The adapter may reconnect for them. */
	changes: number;
	/** The connection ended during such a call */
	disconnected: boolean;
	closed: boolean;
}

/** A message as the hooks are asked for it */
interface Delivery {
	/** Topic */
	type: string;
	/** Names that a hook can use for it */
	names: readonly string[];
	/** Names whose schemas describe the payload when the topic has none */
	schemaNames: readonly string[];
	payload: unknown;
	message: unknown;
}

/** Messages of one topic that no hook took */
interface Unexpected {
	count: number;
	/** The wait step that would have taken it, but has its message */
	nearest?: string;
}

const listNames = (names: Iterable<string>) => Array.from(names, (name) => `"${name}"`).join(", ");

interface HookParams {
	topics: string[];
	matcher?: (message: unknown) => boolean;
	timeout?: number;
}

/** Wildcards of the brokers. Only for messages to the user: whether a name covers a topic, the broker decides. */
const isPattern = (name: string) => /[*#?[]/.test(name);

/**
 * Names of a message for hooks and schemas.
 *
 * A hook for the real topic also gets a message that came for a pattern. When the test case subscribed to
 * the topic itself, that subscription decides, also after its end.
 */
function namesOf(
	topic: string,
	{ topics, named }: { topics: ReadonlySet<string>; named: ReadonlySet<string> },
	subscriptions: readonly string[] | "all" = [topic]
): Pick<Delivery, "names" | "schemaNames"> {
	const isForAll = subscriptions === "all";
	const held = isForAll ? [...topics] : subscriptions;
	const names = held.length === 0 || named.has(topic) ? held : [...held, topic];
	// Where every name gets every message, a name says nothing about the payload
	return { names, schemaNames: isForAll ? [] : held };
}

/**
 * Subscriber Component
 *
 * @template T - Topics type for topic validation
 * @template A - The adapter
 */
export class Subscriber<
	T extends Topics<T> = DefaultTopics,
	A extends IMQAdapter = UnknownSubscriberAdapter,
> extends BaseComponent<SubscriberStepBuilder<T, A>> {
	private readonly _adapter: A;
	private readonly _codec: Codec;
	private readonly _schemas: ReadonlyMap<string, SchemaLike>;
	private readonly _validation?: MQValidationOptions;
	private readonly _autoSubscribe: boolean;

	/** By test case, from the moment on in which the adapter is asked for a subscriber */
	private readonly subscriptions = new Map<string, Promise<TestCaseSubscription>>();
	/** The same, as soon as they are there */
	private readonly opened = new Map<string, TestCaseSubscription>();
	/** Topics that the hooks of a test case name */
	private readonly hookTopics = new Map<string, Set<string>>();
	/** Messages of topics that no hook of the test case names, counted by topic */
	private readonly unexpected = new Map<string, Map<string, Unexpected>>();

	readonly role = "resource";

	constructor(name: string, options: SubscriberOptions<T, A>) {
		checkComponentOptions(new.target.name, name, options, {
			adapter: queueAdapterCheck("createSubscriber"),
			codec: checkCodec,
			schema: checkTopicSchemas,
			validation: switchesCheck("validateMessages"),
			autoSubscribe: checkBoolean,
		});
		super(name);
		this._adapter = options.adapter;
		this._codec = options.codec ?? defaultJsonCodec;
		this._schemas = new Map(Object.entries(options.schema ?? {}));
		this._validation = options.validation;
		this._autoSubscribe = options.autoSubscribe ?? true;
	}

	createStepBuilder(context: ITestCaseContext): SubscriberStepBuilder<T, A> {
		return new SubscriberStepBuilder<T, A>(context, this);
	}

	getResources(): readonly object[] {
		return [this._adapter];
	}

	get validationOptions(): MQValidationOptions | undefined {
		return this._validation;
	}

	// =========================================================================
	// Subscription of a test case
	// =========================================================================

	/** Everything in a test case that needs the adapter shares the promise of the first one */
	private subscriptionOf(testCaseId: string): Promise<TestCaseSubscription> {
		const known = this.subscriptions.get(testCaseId);
		if (known) return known;
		const opening = this.openSubscription(testCaseId);
		this.subscriptions.set(testCaseId, opening);
		opening.catch(() => {
			if (this.subscriptions.get(testCaseId) === opening) this.subscriptions.delete(testCaseId);
		});
		return opening;
	}

	private async openSubscription(testCaseId: string): Promise<TestCaseSubscription> {
		const adapter = await this._adapter.createSubscriber(this._codec);
		const subscription: TestCaseSubscription = {
			adapter,
			topics: new Set(),
			named: new Set(),
			changes: 0,
			disconnected: false,
			closed: false,
		};
		this.opened.set(testCaseId, subscription);
		adapter.onMessage((topic, message, subscriptions) =>
			this.handleMessage(testCaseId, subscription, topic, message, subscriptions)
		);
		adapter.onError((error) => this.trackUnhandledError(toError(error), testCaseId));
		adapter.onDisconnect(() => this.handleDisconnect(testCaseId, subscription));
		return subscription;
	}

	/**
	 * Subscribe to topics. Without `params` the adapter uses its defaults, and a later explicit call
	 * may still set them for the topic.
	 */
	private async addTopics(testCaseId: string, topics: string[], step?: Step): Promise<void> {
		if (topics.length === 0) return;
		const { subscribeParams } = Object(step?.params) as { subscribeParams?: object };
		await this.change(testCaseId, topics, step, async (subscription) => {
			for (const topic of topics) {
				subscription.topics.add(topic);
				subscription.named.add(topic);
			}
			await subscription.adapter.subscribe(topics, subscribeParams);
		});
	}

	private async change(
		testCaseId: string,
		topics: string[],
		step: Step | undefined,
		call: (subscription: TestCaseSubscription) => Promise<void>
	): Promise<void> {
		const place = { ...this.place(), topics };
		if (!this.isStarted()) {
			throw createError("ERR_NOT_STARTED", { ...place, state: this.state, method: step?.type ?? "subscribe" });
		}
		const { timeout = 0 } = Object(step?.params) as { timeout?: number };
		const reason = `no confirmation within ${timeout} ms`;
		const work = async () => {
			const opening = this.subscriptionOf(testCaseId);
			const subscription = await opening;
			if (this.subscriptions.get(testCaseId) !== opening) {
				throw createError("ERR_SUBSCRIBE", { ...place, reason: "the test case has ended" });
			}
			await this.watchChange(testCaseId, subscription, () => call(subscription));
		};
		try {
			await withLimit(work(), patience(timeout), () => createError("ERR_SUBSCRIBE", { ...place, reason }));
		} catch (cause) {
			throw queueError("ERR_SUBSCRIBE", place, cause);
		}
	}

	/** Tell a reconnect that the adapter makes for a new topic from a lost connection */
	private async watchChange(
		testCaseId: string,
		subscription: TestCaseSubscription,
		call: () => Promise<void>
	): Promise<void> {
		let isDone = false;
		subscription.changes++;
		try {
			await call();
			isDone = true;
		} finally {
			subscription.changes--;
			if (subscription.changes === 0 && subscription.disconnected) {
				subscription.disconnected = false;
				if (!isDone || !subscription.adapter.isConnected) this.handleDisconnect(testCaseId, subscription);
			}
		}
	}

	private async closeSubscription(testCaseId: string): Promise<void> {
		const opening = this.subscriptions.get(testCaseId);
		this.subscriptions.delete(testCaseId);
		// Who asked for the adapter gets the error when it could not be opened
		const subscription = await opening?.catch(() => undefined);
		if (!subscription) return;
		if (this.opened.get(testCaseId) === subscription) this.opened.delete(testCaseId);
		subscription.closed = true;
		try {
			await subscription.adapter.close();
		} catch (error) {
			this.trackUnhandledError(toError(error), testCaseId);
		}
	}

	// =========================================================================
	// Events of the adapter
	// =========================================================================

	/** @returns whether its hooks took it without an error */
	private async handleMessage(
		testCaseId: string,
		subscription: TestCaseSubscription,
		topic: string,
		message: unknown,
		subscriptions?: readonly string[] | "all"
	): Promise<boolean> {
		if (subscription.closed) return false;
		const payload = isObject(message) && "payload" in message ? message.payload : message;
		if (!subscriptions && !subscription.named.has(topic) && [...subscription.named].some(isPattern)) {
			this.noteUnmatched(topic, testCaseId, payload);
			const error = this.missingSubscriptions(topic, subscription);
			this.trackUnhandledError(error, testCaseId);
			// It may be for each of them, but not for one with other names only
			for (const wait of this.openWaits(testCaseId)) {
				if (wait.messageTypes?.some((name) => name === topic || isPattern(name))) this.rejectHook(wait, error);
			}
			return false;
		}
		const delivery = { type: topic, ...namesOf(topic, subscription, subscriptions), payload, message };
		const { names } = delivery;
		const hookTopics = this.hookTopics.get(testCaseId);
		if (!names.some((name) => hookTopics?.has(name))) this.noteUnexpected(testCaseId, topic);

		try {
			this.autoValidate(delivery);
		} catch (error) {
			this.refuse(testCaseId, delivery, toError(error));
			return false;
		}

		try {
			const { hooks, wait } = this.dispatch(delivery, { testCaseId, names, exclusive: false });
			for (const hook of hooks) stampMetadata(hook.step, { message });
			// The step of the wait runs its handlers. It does not have to wait for those of the hooks.
			if (wait) this.resolveHook(wait, delivery);
			const observers = hooks.filter((hook) => hook !== wait);
			if (hooks.length === 0) this.noteDouble(testCaseId, delivery);
			const { failed } = await this.runHooks({ hooks: observers, observers }, message, { context: delivery });
			return !failed;
		} catch (error) {
			this.trackUnhandledError(toError(error), testCaseId);
			return false;
		}
	}

	/** An adapter written for 0.9 around one with patterns passes on two arguments. No hook would get the message. */
	private missingSubscriptions(topic: string, { named }: TestCaseSubscription): Error {
		return createError("ERR_INVALID_ARGUMENT", {
			method: "handler",
			owner: `the adapter of Subscriber "${this.name}"`,
			argument: "subscriptions",
			expected: `the names whose subscription "${topic}" came for`,
			received: "undefined",
			hint: `the adapter has to pass on all three arguments of the handler of onMessage(). The test case has subscribed to ${listNames(named)}.`,
		});
	}

	/** An invalid message fails the wait that it was for. Without one it still fails the test case. */
	private refuse(testCaseId: string, { type: topic, names, payload }: Delivery, error: Error): void {
		this.noteUnmatched(topic, testCaseId, payload);
		this.trackUnhandledError(error, testCaseId);
		const wait = this.openWaits(testCaseId).find(({ messageTypes }) =>
			messageTypes?.some((name) => names.includes(name))
		);
		if (wait) this.rejectHook(wait, error);
	}

	private handleDisconnect(testCaseId: string, subscription: TestCaseSubscription): void {
		if (subscription.closed) return;
		if (subscription.changes > 0) {
			subscription.disconnected = true;
			return;
		}
		this.failOpenWaits("the broker connection was lost", testCaseId);
	}

	private failOpenWaits(reason: string, testCaseId?: string): void {
		for (const hook of this.openWaits(testCaseId)) {
			this.rejectHook(
				hook,
				createError("ERR_CONNECTION_CLOSED", { ...this.place(), ...this.describeWait(hook.step, []), reason })
			);
		}
	}

	/** Waits that have not got their message */
	private openWaits(testCaseId?: string): Hook[] {
		const hooks = testCaseId === undefined ? this.hooks : this.hooks.candidates(undefined, testCaseId);
		return [...hooks].filter((hook) => hook.pending && !hook.resolved && !hook.taken);
	}

	// =========================================================================
	// Hook Registration (Phase 1 + 1.5)
	// =========================================================================

	/** Register a hook for the step. It has to belong to a test case. */
	async registerHook(step: Step): Promise<Hook> {
		const testCaseId = this.testCaseOf(step);
		const hook = await super.registerHook(step, step.type === "waitMessage");
		hook.callCount = 0;

		const topics = this.hookTopics.get(testCaseId) ?? new Set();
		this.hookTopics.set(testCaseId, topics);
		for (const topic of hook.messageTypes ?? []) topics.add(topic);
		return hook;
	}

	/** Subscribe to the topics of all hooks at once */
	async afterHooksRegistered(testCaseId: string): Promise<void> {
		if (this._autoSubscribe) await this.addTopics(testCaseId, [...(this.hookTopics.get(testCaseId) ?? [])]);
	}

	private testCaseOf({ testCaseId, type: method, params }: Step): string {
		if (testCaseId !== undefined) return testCaseId;
		const { topics } = params as { topics: string[] };
		throw createError("ERR_HOOK_OUTSIDE_TEST_CASE", {
			component: this.name,
			method,
			topic: topics.join(", ") || undefined,
			phase: "init() or stop",
		});
	}

	// =========================================================================
	// Step Execution (Phase 2)
	// =========================================================================

	async executeStep(step: Step, context?: StepContext): Promise<void> {
		switch (step.type) {
			case "onMessage":
				// Hook mode - no-op, triggered by incoming messages
				return;
			case "waitMessage":
				return this.executeWaitMessage(step, context);
			case "subscribe":
				return this.executeSubscribe(step);
			case "unsubscribe":
				return this.executeUnsubscribe(step);
			default:
				throw this.unknownStep(step);
		}
	}

	private async executeWaitMessage(step: Step, context?: StepContext): Promise<void> {
		const { timeout = 5000 } = step.params as HookParams;
		const hook = this.hookOf(step);
		try {
			// The message may have arrived already
			const delivery = (await this.awaitHook(hook, timeout, context)) as Delivery;
			await this.executeHandlers(step, delivery.message, delivery);
		} finally {
			// One that has its message stays, to recognize a second one
			if (!hook.taken) this.removeHook(hook.id);
		}
	}

	private async executeSubscribe(step: Step): Promise<void> {
		const { topics } = step.params as { topics: string[] };
		const testCaseId = this.testCaseOf(step);
		// None are named: all topics of the hooks
		const all = topics.length > 0 ? topics : [...(this.hookTopics.get(testCaseId) ?? [])];
		await this.addTopics(testCaseId, all, step);
	}

	private async executeUnsubscribe(step: Step): Promise<void> {
		const { topics } = step.params as { topics: string[] };
		const testCaseId = this.testCaseOf(step);
		const subscription = await this.subscriptions.get(testCaseId);
		if (!subscription) return;
		// None are named: all topics that the test case has
		const held = [...subscription.topics].filter((topic) => topics.length === 0 || topics.includes(topic));
		if (held.length === 0) return;
		await this.change(testCaseId, held, step, async ({ adapter }) => {
			for (const topic of held) subscription.topics.delete(topic);
			await adapter.unsubscribe(held);
		});
	}

	// =========================================================================
	// Schemas
	// =========================================================================

	/** Schema of the payloads of a topic */
	lookupSchema(topic: string): SchemaLike | undefined {
		return this._schemas.get(topic);
	}

	protected schemaNames(): string[] {
		return [...this._schemas.keys()];
	}

	private autoValidate({ type: topic, schemaNames, payload }: Delivery): void {
		if (this._validation?.validateMessages === false) return;
		const names = this.withSchema(topic, schemaNames);
		if (names.length === 0) return;
		this.validateAsOneOf(names, topic, payload, { direction: "subscribe", kind: "Auto-validation" });
	}

	/** Whose schema describes a payload: the topic, or those of the names that have one */
	private withSchema(topic: string, names: readonly string[]): readonly string[] {
		return this._schemas.has(topic) ? [topic] : names.filter((name) => this._schemas.has(name));
	}

	/** Passes when one of the schemas accepts the payload. Patterns that overlap may describe different ones. */
	private validateAsOneOf(
		names: readonly string[],
		topic: string,
		payload: unknown,
		check: { direction: string; kind?: string }
	): undefined | Promise<void> {
		const place = { ...this.place(), operation: topic, ...check };
		const issues: string[] = [];
		for (const name of names) {
			const schemaOf = name === topic ? undefined : `schema of "${name}"`;
			try {
				return validatePayload(payload, {
					place: { ...place, schemaOf },
					schema: this.lookupSchema(name),
					known: this.schemaNames(),
					isStep: check.kind === undefined,
				});
			} catch (error) {
				if (names.length === 1 || !(error instanceof ValidationError)) throw error;
				issues.push(`${schemaOf}: ${[error.details.issues ?? error.message].flat().join("; ")}`);
			}
		}
		throw createError("ERR_VALIDATION", { kind: "Validation", ...place, issues, actual: describeValue(payload) });
	}

	// =========================================================================
	// Hook Matching
	// =========================================================================

	protected createHookMatcher(step: Step): (data: unknown) => boolean {
		const { topics, matcher } = step.params as HookParams;
		return typedMatcher(topics, (data) => {
			const { names, message } = data as Delivery;
			return topics.some((name) => names.includes(name)) && (!matcher || matcher(message));
		});
	}

	// =========================================================================
	// Handler Execution
	// =========================================================================

	/** @param delivery - Whose schema is asked for: a wait for several topics or a pattern does not know the topic before */
	protected async executeHandler(handler: Handler, step: Step, payload: unknown, delivery?: unknown): Promise<unknown> {
		const { schema } = handler.params as { schema?: SchemaLike };
		if (handler.type !== "validate" || schema) return this.executeCommonHandler(handler, step, payload);

		// The schema of a topic describes the payload, not the message around it
		const { type: topic, names, schemaNames } = delivery as Delivery;
		const hasPayload = isObject(payload) && "payload" in payload;
		const own = (step.params as HookParams).topics.filter((name) => names.includes(name));
		const [ofHook, ofMessage] = [own, schemaNames].map((list) => this.withSchema(topic, list));
		const found = ofHook.length > 0 ? ofHook : ofMessage;
		const value = hasPayload ? payload.payload : payload;
		// Without a schema the topic is the one to ask for
		await this.validateAsOneOf(found.length > 0 ? found : [topic], topic, value, { direction: "message" });
		return undefined;
	}

	// =========================================================================
	// Findings
	// =========================================================================

	/** A name that nobody has subscribed to gets nothing, whatever arrives */
	protected override waitHint({ testCaseId = "", params }: Step): string | undefined {
		const held = this.opened.get(testCaseId)?.topics ?? new Set();
		const missing = (params as HookParams).topics.filter((topic) => !held.has(topic));
		if (missing.length === 0) return undefined;
		const names = listNames(missing);
		const call = `subscribe(${missing.length > 1 ? `[${names}]` : names})`;
		if (held.size === 0) return `${call}. The test case has subscribed to nothing.`;
		const known = `The test case has subscribed only to ${listNames(held)}`;
		if (missing.some(isPattern)) return `${call}. ${known}.`;
		return `check that the other side sends it. ${known}; if that does not cover ${names}, ${call}.`;
	}

	/** A message for a wait step that has got its one. A message that every matcher refuses is none of these. */
	private noteDouble(testCaseId: string, delivery: Delivery): void {
		for (const hook of this.hooks.candidates(delivery.type, testCaseId)) {
			if (!hook.pending || !hook.taken || !wouldAccept(hook, delivery)) continue;
			this.noteUnexpected(testCaseId, delivery.type, `${stepLabel(hook.step)}, which has its message already`);
			return;
		}
	}

	private noteUnexpected(testCaseId: string, topic: string, nearest?: string): void {
		const all = this.unexpected.get(testCaseId) ?? new Map<string, Unexpected>();
		this.unexpected.set(testCaseId, all);
		const known = all.get(topic);
		if (known) known.count++;
		else all.set(topic, { count: 1, nearest });
	}

	getWarnings(testCaseId: string): readonly TestWarning[] {
		return [...(this.unexpected.get(testCaseId) ?? [])].map(([operation, { count, nearest }]) =>
			createWarning("WARN_UNEXPECTED_MESSAGE", { ...this.place(), kind: "message", operation, count, nearest })
		);
	}

	// =========================================================================
	// Phase 3: Cleanup
	// =========================================================================

	/** Also closes the adapter of the test case. A second call does nothing. */
	clearHooks(testCaseId?: string): void | Promise<void> {
		super.clearHooks(testCaseId);
		if (testCaseId === undefined) {
			this.hookTopics.clear();
			this.unexpected.clear();
			return;
		}
		this.hookTopics.delete(testCaseId);
		this.unexpected.delete(testCaseId);
		return this.closeSubscription(testCaseId);
	}

	// =========================================================================
	// Lifecycle
	// =========================================================================

	protected async doStart(): Promise<void> {
		// Nothing to connect: every test case gets its own adapter
	}

	protected async doStop(): Promise<void> {
		this.failOpenWaits("the component was stopped");
		await Promise.all([...this.subscriptions.keys()].map((testCaseId) => this.closeSubscription(testCaseId)));
		this.clearHooks();
	}
}

/** Asks a matcher only for a warning, so an error in it says no */
function wouldAccept(hook: Hook, delivery: Delivery): boolean {
	try {
		return hook.isMatch(delivery);
	} catch {
		return false;
	}
}
