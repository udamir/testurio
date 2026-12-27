/** The constructor of Subscriber, which knows the types of every adapter in `MQAdapters` */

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
import { Subscriber as SubscriberClass, type SubscriberOptions } from "./subscriber.class";

export type { SubscriberOptions } from "./subscriber.class";

/** `Extract`, because of `A & IMQAdapter` the compiler would read the messages of IMQAdapter, which are unknown */
type For<A> = new <T extends Topics<T> = DefaultTopics>(
	name: string,
	options: SubscriberOptions<T, A>
) => Subscriber<T, Extract<A, IMQAdapter>>;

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
	new <T extends Topics<T> = DefaultTopics, A extends IMQAdapter = UnknownSubscriberAdapter>(
		name: string,
		options: SubscriberOptions<T, A>
	): Subscriber<T, A>;
	new <T extends Topics<T> = DefaultTopics>(
		name: string,
		options: SubscriberOptions<T, AnySubscriberAdapter>
	): Subscriber<T, AnySubscriberAdapter>;
};

export interface Subscriber<T extends Topics<T> = DefaultTopics, A extends IMQAdapter = UnknownSubscriberAdapter>
	extends SubscriberClass<T, A> {}
export const Subscriber: SubscriberConstructor = SubscriberClass;
