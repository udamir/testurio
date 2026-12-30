/** The constructor of Publisher, which knows the types of every adapter in `MQAdapters` */

import type { InferMQTopics, MQSchemaInput } from "../../validation";
import type {
	AdapterName,
	ChildName,
	DefaultTopics,
	IMQAdapter,
	MQAdapters,
	Overloads,
	Topics,
	UnknownPublisherAdapter,
} from "../mq.base";
import { Publisher as PublisherClass, type PublisherOptions, type PublisherSchemaOptions } from "./publisher.class";

export type { PublisherOptions } from "./publisher.class";

/** `Extract`, because of `A & IMQAdapter` the compiler would read the options of IMQAdapter, which are unknown */
type For<A> = {
	new <S extends MQSchemaInput>(
		name: string,
		options: PublisherSchemaOptions<S, A>
	): Publisher<InferMQTopics<S>, Extract<A, IMQAdapter>>;
	new <T extends Topics<T> = DefaultTopics>(
		name: string,
		options: PublisherOptions<T, A>
	): Publisher<T, Extract<A, IMQAdapter>>;
};

/** Those of children come before those of their parents */
type Signatures<N extends AdapterName> = [N] extends [never]
	? unknown
	: Signatures<ChildName<N>> &
			Overloads<{ [K in Exclude<N, ChildName<N>>]: For<MQAdapters[K]> }[Exclude<N, ChildName<N>>]>;

/**
 * One signature for each adapter in `MQAdapters`, so that the topics can be the only type argument. The last
 * one is for all other adapters.
 */
export type PublisherConstructor = Signatures<AdapterName> & {
	/** Three type arguments, so that `Publisher<Topics, Adapter>` means the next signature */
	new <S extends MQSchemaInput, A extends IMQAdapter, _Inferred>(
		name: string,
		options: PublisherSchemaOptions<S, A>
	): Publisher<InferMQTopics<S>, A>;
	new <T extends Topics<T> = DefaultTopics, A extends IMQAdapter = UnknownPublisherAdapter>(
		name: string,
		options: PublisherOptions<T, A>
	): Publisher<T, A>;
};

export interface Publisher<T extends Topics<T> = DefaultTopics, A extends IMQAdapter = UnknownPublisherAdapter>
	extends PublisherClass<T, A> {}
export const Publisher: PublisherConstructor = PublisherClass;
