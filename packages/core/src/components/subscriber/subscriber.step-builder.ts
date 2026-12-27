/**
 * Subscriber Step Builder
 *
 * Builder for subscriber operations.
 * Pure data builder - contains NO execution logic.
 */

import { createError } from "../../errors/create-error";
import { BaseStepBuilder } from "../base/step-builder";
import type { WaitOptions } from "../base/wait-options";
import type {
	DefaultTopics,
	HookMessage,
	HookName,
	IMQAdapter,
	SubscribeParamsOf,
	Topics,
	UnknownSubscriberAdapter,
} from "../mq.base";
import { SubscriberSubscribeStepBuilder } from "./subscriber.action-step-builder";
import { SubscriberHookBuilder } from "./subscriber.hook-builder";

/**
 * Subscriber Step Builder
 *
 * Provides declarative API for subscribing to messages.
 * All methods register steps - no execution logic here.
 *
 * Uses self-referential constraint `T extends Topics<T>` which:
 * - Does NOT require T to have an index signature
 * - Allows strict typing with specific topic keys
 *
 * @template T - Topics type for topic validation
 * @template A - The adapter
 */
export class SubscriberStepBuilder<
	T extends Topics<T> = DefaultTopics,
	A extends IMQAdapter = UnknownSubscriberAdapter,
> extends BaseStepBuilder {
	/** For the compiler only: a Subscriber of other topics or of another adapter has another type */
	protected declare readonly _types?: { topics: T; adapter: A };

	/**
	 * Handle incoming message. Every hook that matches gets it, and a wait step as well.
	 *
	 * Works regardless of timing - message can arrive before or after step starts.
	 *
	 * @param topic - Topic name to match
	 * @param options - Optional matcher function to filter messages
	 */
	onMessage<const K extends string>(
		topic: HookName<T, A, K>,
		options?: { matcher?: (message: HookMessage<T, A, K>) => boolean }
	): SubscriberHookBuilder<HookMessage<T, A, K>> {
		const check = this.argumentsOf("onMessage");
		check.name("topic", topic);
		this.requireTestCase("onMessage", [topic]);
		check.hookOptions(options);
		// Subscription happens in registerHook() at runtime
		return this.registerStep(
			{
				type: "onMessage",
				description: `Handle message from ${topic}`,
				params: {
					topic,
					topics: [topic],
					matcher: options?.matcher,
				},
				handlers: [],
				mode: "hook",
			},
			SubscriberHookBuilder<HookMessage<T, A, K>>
		);
	}

	/**
	 * Wait for incoming message.
	 *
	 * A message that arrived since the start of the test case counts as well, so the step can follow
	 * the one that causes the message. Every wait step needs its own message.
	 *
	 * @param topic - Topic name to match
	 * @param options.matcher - Filter by the message
	 * @param options.strictOrder - A message before the step started is an error
	 */
	waitMessage<const K extends string>(
		topic: HookName<T, A, K>,
		options?: { matcher?: (message: HookMessage<T, A, K>) => boolean } & WaitOptions
	): SubscriberHookBuilder<HookMessage<T, A, K>> {
		const check = this.argumentsOf("waitMessage");
		check.name("topic", topic);
		this.requireTestCase("waitMessage", [topic]);
		check.hookOptions(options, ["matcher", "strictOrder"]);
		// Subscription happens in registerHook() at runtime
		return this.registerStep(
			{
				type: "waitMessage",
				description: `Wait for message from ${topic}`,
				params: {
					topic,
					topics: [topic],
					matcher: options?.matcher,
					strictOrder: options?.strictOrder,
				},
				handlers: [],
				mode: "wait",
			},
			SubscriberHookBuilder<HookMessage<T, A, K>>
		);
	}

	/**
	 * Wait for a message from one of several topics.
	 *
	 * @param topics - Array of topic names
	 * @param options.matcher - Filter by the message
	 * @param options.strictOrder - A message before the step started is an error
	 */
	waitMessageFrom<const K extends string>(
		topics: readonly HookName<T, A, K>[],
		options?: { matcher?: (message: HookMessage<T, A, K>) => boolean } & WaitOptions
	): SubscriberHookBuilder<HookMessage<T, A, K>> {
		const check = this.argumentsOf("waitMessageFrom");
		check.names("topics", topics);
		this.requireTestCase("waitMessageFrom", topics);
		check.hookOptions(options, ["matcher", "strictOrder"]);
		// Subscription happens in registerHook() at runtime
		return this.registerStep(
			{
				type: "waitMessage",
				description: `Wait for message from [${topics.join(", ")}]`,
				params: {
					// For messages that name the step
					topic: topics.join(", "),
					topics,
					matcher: options?.matcher,
					strictOrder: options?.strictOrder,
				},
				handlers: [],
				mode: "wait",
			},
			SubscriberHookBuilder<HookMessage<T, A, K>>
		);
	}

	/**
	 * Imperatively subscribe to one or more topics for this test case.
	 *
	 * - `subscribe('topic')` — single topic.
	 * - `subscribe(['a', 'b'])` — batched: one broker call (Kafka batches into a single subscribe + run cycle).
	 * - `subscribe()` — subscribes to every topic this test case has referenced via
	 *   `onMessage` / `waitMessage` / `waitMessageFrom`. Useful in `autoSubscribe: false` mode.
	 *
	 * @param topic - Single topic, array of topics, or none for all
	 * @param params - Optional per-call subscribe-level overrides (adapter-specific)
	 */
	subscribe<const K extends string>(
		topic?: HookName<T, A, K> | readonly HookName<T, A, K>[],
		params?: Partial<SubscribeParamsOf<A>>
	): SubscriberSubscribeStepBuilder {
		const topics = this.topicsOf("subscribe", topic);
		return this.registerStep(
			{
				type: "subscribe",
				description:
					topics.length === 0
						? "Subscribe to all hook-derived topics for this test case"
						: `Subscribe to [${topics.join(", ")}]`,
				params: { topics, subscribeParams: params },
				handlers: [],
				mode: "action",
			},
			SubscriberSubscribeStepBuilder
		);
	}

	/**
	 * Imperatively unsubscribe from one or more topics for this test case.
	 *
	 * - `unsubscribe('topic')` — single topic.
	 * - `unsubscribe(['a', 'b'])` — batched.
	 * - `unsubscribe()` — unsubscribes from every topic
	 *   this test case currently holds.
	 *
	 * @param topic - Single topic, array of topics, or none for all
	 */
	unsubscribe<const K extends string>(
		topic?: HookName<T, A, K> | readonly HookName<T, A, K>[]
	): SubscriberSubscribeStepBuilder {
		const topics = this.topicsOf("unsubscribe", topic);
		return this.registerStep(
			{
				type: "unsubscribe",
				description:
					topics.length === 0
						? "Unsubscribe from all currently-held topics for this test case"
						: `Unsubscribe from [${topics.join(", ")}]`,
				params: { topics },
				handlers: [],
				mode: "action",
			},
			SubscriberSubscribeStepBuilder
		);
	}

	/** None for the call without an argument */
	private topicsOf(method: string, topic: string | readonly string[] | undefined): string[] {
		const check = this.argumentsOf(method);
		if (Array.isArray(topic)) check.names("topic", topic);
		else if (topic !== undefined) check.name("topic", topic);
		const topics = topic === undefined ? [] : [topic].flat();
		this.requireTestCase(method, topics);
		return topics;
	}

	/** A subscription belongs to one test case and ends with it */
	private requireTestCase(method: string, topics: readonly string[]): void {
		const { phase, name: component } = this;
		if (phase !== "init" && phase !== "stop") return;
		throw createError("ERR_HOOK_OUTSIDE_TEST_CASE", {
			component,
			method,
			phase,
			topic: topics.length > 0 ? topics.join(", ") : undefined,
		});
	}
}
