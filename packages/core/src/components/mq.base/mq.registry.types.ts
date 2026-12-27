/**
 * What the compiler knows about message queue adapters: which there are, and the types that each of them
 * gives to Publisher and Subscriber.
 */

import type { Codec } from "../../codecs";
import type { IsUnknown } from "../../protocols/base";
import type { IMQAdapter, IMQPublisherAdapter, IMQSubscriberAdapter } from "./mq.adapter.types";
import type { IsPattern, Matches, PatternText } from "./mq.patterns.types";
import type { IsLooseMode, Topic } from "./mq.types";

// =============================================================================
// Adapters
// =============================================================================

/**
 * Adapters whose options and messages `new Publisher<Topics>(...)` and `new Subscriber<Topics>(...)` know
 * from the option `adapter`. The package of an adapter adds it, in the file of its class:
 *
 * ```typescript
 * declare module "testurio" {
 *   interface MQAdapters {
 *     nats: NatsAdapter;
 *   }
 * }
 * ```
 *
 * Its `type` has to be a literal, `readonly type = "nats"`.
 */
// biome-ignore lint/suspicious/noEmptyInterface: the packages of the adapters add them
export interface MQAdapters {}

/**
 * The compiler does not know the adapter, so it allows no options. Reasons:
 *
 * - The adapter is not in `MQAdapters`, or its `type` is no literal, or its options are `unknown`. Add it, or
 *   give its type: `new Publisher<Topics, MyAdapter>(...)`.
 * - It is chosen at run time. Give the type: `new Publisher<Topics, typeof adapter>(...)`.
 * - The type `Publisher<Topics>` of a variable or a parameter does not name the adapter. Write
 *   `Publisher<Topics, KafkaAdapter>`.
 * - There are two versions of testurio in the project, see `pnpm why testurio`. An adapter from a CommonJS file
 *   in a file with ES modules is the same for the compiler: give its type, `typeof adapter`.
 * - An entry of its `publishBatch()` has no field `payload`.
 */
export interface AdapterTypeNeeded {
	readonly "the type of the adapter is needed": never;
}

/** Options of an adapter that the compiler does not know: none */
export interface UnknownOptions {
	readonly [option: string]: AdapterTypeNeeded;
}

/** What every entry of `publishBatch()` has */
interface BatchEntry {
	payload: unknown;
}

/** An adapter that the compiler does not know. Topics and payloads are checked, options are not possible. */
export type UnknownPublisherAdapter = IMQAdapter<unknown, UnknownOptions, BatchEntry, unknown>;

/** The same for a Subscriber. It may be a fanout exchange, so a payload is the one of any topic. */
export type AnySubscriberAdapter = IMQAdapter<
	{ topic: string; payload: unknown },
	UnknownOptions,
	BatchEntry,
	undefined
>;

/** The same without fanout exchanges, so a payload belongs to its topic */
export type UnknownSubscriberAdapter = AnySubscriberAdapter & { readonly patterns?: "none" | "amqp" | "glob" };

/** Names in `MQAdapters`. An entry whose `type` is no literal fits every adapter, so it could take the place of another one. */
export type AdapterName = {
	[N in keyof MQAdapters]: MQAdapters[N] extends { readonly type: infer Type }
		? string extends Type
			? never
			: N
		: never;
}[keyof MQAdapters];

/**
 * Adapters of N that extend another one of N. Their signature has to come first, because they also fit the
 * one of their parent.
 */
export type ChildName<N extends AdapterName> = {
	[K in N]: true extends {
		[M in N]: MQAdapters[K] extends MQAdapters[M] ? (MQAdapters[M] extends MQAdapters[K] ? false : true) : false;
	}[N]
		? K
		: never;
}[N];

/** A | B as A & B. Of constructors this makes one with several signatures. */
export type Overloads<U> = (U extends unknown ? (value: U) => void : never) extends (value: infer I) => void
	? I
	: unknown;

// =============================================================================
// Types of an adapter
// =============================================================================

/**
 * What fits every member of a union: the fields that all have, with values that all take. One type stays
 * as it is. This form, and not a question whether O is a union, keeps `Publisher<Topics, KafkaAdapter>`
 * assignable to `Publisher<Topics>`.
 */
type ForAll<O, None> =
	IsUnknown<O> extends true
		? None
		: [Overloads<O>] extends [never]
			? None
			: [keyof Overloads<O>, O] extends [keyof O, Overloads<O>]
				? O
				: Pick<Overloads<O>, keyof O & keyof Overloads<O>>;

/** Each member of a union has its own, `none` when it declares nothing */
type DeclaredPatterns<A> = A extends { readonly patterns?: infer S }
	? unknown extends S
		? "none"
		: Exclude<S, undefined>
	: "none";

/** Names are patterns only when all members of a union read them in the same way */
export type PatternsOf<A> = [DeclaredPatterns<A>] extends ["amqp"]
	? "amqp"
	: [DeclaredPatterns<A>] extends ["glob"]
		? "glob"
		: [Extract<DeclaredPatterns<A>, "all">] extends [never]
			? "none"
			: "all";

type PublisherOf<A> = A extends { createPublisher(codec: Codec): Promise<infer P> } ? P : never;
type SubscriberOf<A> = A extends { createSubscriber(codec: Codec): Promise<infer S> } ? S : never;
type DeclaredOptions<A> =
	PublisherOf<A> extends infer P ? (P extends IMQPublisherAdapter<infer O, infer _B> ? O : never) : never;
type DeclaredEntry<A> =
	PublisherOf<A> extends infer P ? (P extends IMQPublisherAdapter<infer _O, infer B> ? B : never) : never;

export type MessageOfAdapter<A> =
	SubscriberOf<A> extends infer S ? (S extends IMQSubscriberAdapter<infer M, infer _P> ? M : never) : never;
export type SubscribeParamsOf<A> =
	SubscriberOf<A> extends infer S ? (S extends IMQSubscriberAdapter<infer _M, infer P> ? P : never) : never;

/** Options of `publish()` */
export type OptionsOf<A> = ForAll<DeclaredOptions<A>, UnknownOptions>;
/** An entry of `publishBatch()` with the payload P. An adapter whose entry has no payload is not complete. */
export type BatchOf<A, P> =
	ForAll<DeclaredEntry<A>, BatchEntry> extends infer E
		? "payload" extends keyof E
			? TypedMessage<E, string, P>
			: AdapterTypeNeeded
		: never;

/** The type of a field that the adapter does not have. Its name is a part of the error. */
export interface NoSuchField {
	readonly "the adapter has no such field": never;
}

/**
 * W without further fields. TypeScript looks for those only in a literal, so F has the fields of what is given, of
 * all members when it is a union.
 */
export type OnlyFields<F extends PropertyKey, W> = W & {
	[X in F]?: X extends keyof W ? unknown : NoSuchField;
};

// =============================================================================
// Topics and messages
// =============================================================================

/** The message of an adapter with the name and the payload type of its topic */
export type TypedMessage<M, N, P> = { [F in keyof M]: F extends "payload" ? P : F extends "topic" ? N : M[F] };

/** The declared topics whose messages a hook for the name K gets */
type TopicsFor<T, S, K extends string> = S extends "all"
	? K extends keyof T
		? keyof T & string
		: never
	: IsPattern<S, K> extends true
		? {
				[N in keyof T & string]: N extends K
					? N
					: IsPattern<S, N> extends true
						? never
						: Matches<S, K, N> extends true
							? N
							: never;
			}[keyof T & string]
		: K extends keyof T & string
			? K
			: never;

/** An adapter that declares no patterns, or one that is known only at run time, may still read it as one */
type LooksLikePattern<K extends string> = K extends
	| `${string}*${string}`
	| `${string}#${string}`
	| `${string}?${string}`
	| `${string}[${string}`
	? true
	: false;

/** The topic of a message that came for the name K and belongs to the declared topic N */
type RealTopic<S, K extends string, N extends string> =
	IsPattern<S, N> extends true
		? PatternText<S, N>
		: N extends K
			? S extends "none"
				? LooksLikePattern<K> extends true
					? string
					: K
				: K
			: N;

/** One message for each topic, so that `message.topic` decides about the payload */
type OneOf<T, A, K extends string, N extends string> = N extends string
	? TypedMessage<MessageOfAdapter<A>, RealTopic<PatternsOf<A>, K, N>, N extends keyof T ? T[N] : never>
	: never;
type EachTopic<T, A, K extends string> = K extends string ? OneOf<T, A, K, TopicsFor<T, PatternsOf<A>, K>> : never;

/** The message that a hook for the name K gets */
export type HookMessage<T, A, K extends string> =
	IsLooseMode<T> extends true
		? TypedMessage<MessageOfAdapter<A>, string, T[keyof T]>
		: PatternsOf<A> extends "all"
			? TypedMessage<MessageOfAdapter<A>, string, T[keyof T]>
			: EachTopic<T, A, K>;

/** The names of K that are no declared topic, and no pattern for one of them */
type WrongName<T, S, K extends string> = { [N in K]: [TopicsFor<T, S, N>] extends [never] ? N : never }[K];

/**
 * K, when each name in it is a declared topic or a pattern for at least one of them. The compiler must not
 * split K, `K extends ...`: it could no longer give `<K extends keyof Topics>(topic: K)` to a hook.
 */
export type HookName<T, A, K extends string> =
	IsLooseMode<T> extends true
		? string
		: [WrongName<T, PatternsOf<A>, K>] extends [never]
			? K
			: Topic<T> | Exclude<K, WrongName<T, PatternsOf<A>, K>>;

/** A pattern is for reading: nothing is published to it */
export type PublishName<T, A> =
	IsLooseMode<T> extends true
		? string
		: { [N in keyof T & string]: IsPattern<PatternsOf<A>, N> extends true ? never : N }[keyof T & string];
