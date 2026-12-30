/** The constructor of Subscriber, which knows the types of every adapter in `MQAdapters` */

import type { MQSchemaInput, ReceivedMQTopics } from "../../validation";
import type {
	AdapterName,
	AnySubscriberAdapter,
	ChildName,
	DefaultTopics,
	IMQAdapter,
	MQAdapters,
	Overloads,
	Topics,
	UnknownSubscriberAdapter,
} from "../mq.base";
import {
	Subscriber as SubscriberClass,
	type SubscriberOptions,
	type SubscriberSchemaOptions,
} from "./subscriber.class";

export type { SubscriberOptions } from "./subscriber.class";

/** `Extract`, because of `A & IMQAdapter` the compiler would read the messages of IMQAdapter, which are unknown */
type For<A> = {
	new <S extends MQSchemaInput>(
		name: string,
		options: SubscriberSchemaOptions<S, A>
	): Subscriber<ReceivedMQTopics<S>, Extract<A, IMQAdapter>>;
	new <T extends Topics<T> = DefaultTopics>(
		name: string,
		options: SubscriberOptions<T, A>
	): Subscriber<T, Extract<A, IMQAdapter>>;
};

/** Those of children come before those of their parents */
type Signatures<N extends AdapterName> = [N] extends [never]
	? unknown
	: Signatures<ChildName<N>> &
			Overloads<{ [K in Exclude<N, ChildName<N>>]: For<MQAdapters[K]> }[Exclude<N, ChildName<N>>]>;

/**
 * One signature for each adapter in `MQAdapters`, so that the topics can be the only type argument. The one
 * before the last is for all other adapters, the last one for those that may be a fanout exchange.
 */
export type SubscriberConstructor = Signatures<AdapterName> & {
	/** Three type arguments, so that `Subscriber<Topics, Adapter>` means the next signature */
	new <S extends MQSchemaInput, A extends IMQAdapter, _Inferred>(
		name: string,
		options: SubscriberSchemaOptions<S, A>
	): Subscriber<ReceivedMQTopics<S>, A>;
	new <T extends Topics<T> = DefaultTopics, A extends IMQAdapter = UnknownSubscriberAdapter>(
		name: string,
		options: SubscriberOptions<T, A>
	): Subscriber<T, A>;
	new <S extends MQSchemaInput>(
		name: string,
		options: SubscriberSchemaOptions<S, AnySubscriberAdapter>
	): Subscriber<ReceivedMQTopics<S>, AnySubscriberAdapter>;
	new <T extends Topics<T> = DefaultTopics>(
		name: string,
		options: SubscriberOptions<T, AnySubscriberAdapter>
	): Subscriber<T, AnySubscriberAdapter>;
};

export interface Subscriber<T extends Topics<T> = DefaultTopics, A extends IMQAdapter = UnknownSubscriberAdapter>
	extends SubscriberClass<T, A> {}
export const Subscriber: SubscriberConstructor = SubscriberClass;
