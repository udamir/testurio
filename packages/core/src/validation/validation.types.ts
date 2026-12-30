/**
 * Validation Types
 *
 * Generic schema interface and type inference utilities for runtime validation.
 * No Zod dependency — any object with a `.parse()` method works.
 */

/* eslint-disable @typescript-eslint/no-empty-object-type */

// ─── Schema Interface ───

/**
 * Generic schema interface compatible with Zod, Valibot, ArkType, etc.
 * Any object with a `.parse()` method that throws on invalid input.
 */
export interface SchemaLike<TOutput = unknown> {
	parse(data: unknown): TOutput;
}

type Conversion = "string" | "number" | "boolean" | "bigint" | "date" | "pipe" | "transform";

/** Is it a schema of zod that converts, also inside of optional() and such? Its result is then not what is sent */
type Converts<S> = S extends { readonly _zod: { readonly def: infer D } }
	? D extends { readonly innerType: infer Inner }
		? Converts<Inner>
		: D extends { readonly getter: () => infer Later }
			? Converts<Later>
			: D extends { readonly options: ReadonlyArray<infer Option> }
				? Converts<Option>
				: D extends { readonly type: Conversion }
					? true
					: false
	: false;

/** unknown when a field of one of the forms is it */
type FieldOf<I> = I extends object ? I[keyof I] : never;

/** The fields of a z.object() that zod knows nothing about, one level deep, also in the forms of a z.union() */
type WithFields<S, I> =
	unknown extends FieldOf<I>
		? S extends { readonly shape: infer Shape }
			? { [K in keyof I]: unknown extends I[K] ? (K extends keyof Shape ? InputOf<Shape[K], I[K]> : I[K]) : I[K] }
			: S extends { readonly options: ReadonlyArray<infer Option> }
				? Option extends unknown
					? InputOf<Option, unknown>
					: never
				: I
		: I;

/**
 * What an object of Standard Schema accepts, for example one of zod. `TOther` when it does not say it. A schema that is
 * written as `z.ZodType<User>` accepts unknown for zod, because only its result is named. This is then the type.
 */
type InputOf<S, TOther> = S extends { readonly _zod: { readonly input: infer I } }
	? unknown extends I
		? true extends Converts<S>
			? I
			: ResultOf<S>
		: WithFields<S, I>
	: S extends { readonly "~standard": { readonly types?: infer T } }
		? NonNullable<T> extends { readonly input: infer I; readonly output: infer O }
			? unknown extends I
				? O
				: I
			: TOther
		: TOther;

/** The same for an own object that says it with `asserts` */
type AssertedBy<S, TOther> = S extends { parse(data: unknown): asserts data is infer T }
	? unknown extends T
		? TOther
		: T
	: TOther;

/** What a schema accepts. unknown when it does not say it */
export type Accepted<S> = S extends { readonly _zod: unknown }
	? InputOf<S, unknown>
	: InputOf<S, AssertedBy<S, unknown>>;

/**
 * The type of a message with this schema: what the schema accepts. This is what is sent and what arrives, because a
 * check does not change the message. An own object with `parse()` may say only the type of its result.
 */
export type WireOf<S> = S extends { readonly _zod: unknown }
	? InputOf<S, unknown>
	: InputOf<S, AssertedBy<S, S extends SchemaLike<infer T> ? T : unknown>>;

type ResultOf<S> = S extends { readonly _zod: { readonly output: infer O } } ? O : unknown;

/** What `brand()` adds to the result of a schema: a symbol of zod whose value holds the names of the brands */
type BrandKey<O> = {
	[K in keyof O & symbol]: O[K] extends { readonly [name in PropertyKey]: true } ? K : never;
}[keyof O & symbol];

/** The kinds of schemas around one other: optional(), default() and such */
type Wrapper = { readonly innerType: unknown };

/** The schemas that describe a part of a value: a field of an object, an item of a list */
type PartsDef<P> =
	| { readonly shape: { readonly [field: string]: P } }
	| { readonly element: P }
	| { readonly valueType: P };

/** The schemas that describe the same value: what is in an optional(), the forms of a union */
type SameDef<P> = { readonly innerType: P } | { readonly options: ReadonlyArray<P> } | { readonly getter: () => P };

/** The parts of a tuple and the sides of `.and()`: the compiler would keep only the widest if they had one name */
type SidesDef<A, B> = { readonly items: A; readonly rest: B } | { readonly left: A; readonly right: B };
type SidesOf<S> = S extends { readonly _zod: { readonly def: SidesDef<infer A, infer B> } }
	? (A extends readonly unknown[] ? A[number] : A) | B
	: never;

type AroundOf<S, TAround> = unknown extends TAround ? S : TAround;

type Less = readonly [never, 0, 1, 2, 3, 4, 5, 6, 7];

/**
 * Is there a value with a brand in the schema? The compiler asks this for every message, so it does not look at the result
 * of an object, which is much work. true when it is too deep to tell, or refers to itself.
 * `TAround`: the schema with the optional(), default() or union() around `S`, which can have a brand as well
 */
type HasBrand<S, TAround = unknown, TDepth extends number = 8> = TDepth extends 0
	? true
	: S extends { readonly _zod: { readonly def: PartsDef<infer Part> } }
		? HasBrand<Part, unknown, Less[TDepth]>
		: S extends { readonly _zod: { readonly def: SameDef<infer Same> } }
			? HasBrand<Same, AroundOf<S, TAround>, Less[TDepth]>
			: [SidesOf<S>] extends [never]
				? [BrandKey<NonNullable<ResultOf<S>>> | BrandKey<NonNullable<ResultOf<TAround>>>] extends [never]
					? false
					: true
				: HasBrand<SidesOf<S>, AroundOf<S, TAround>, Less[TDepth]>;

/**
 * `I`, what a schema of zod accepts, with the brands of its values: a message that arrives has passed the check. Nothing
 * else comes from the result, so a field with a default may still be missing
 */
type Branded<S, I, TAround = unknown, TDepth extends number = 8> = TDepth extends 0
	? Branded<S, I, TAround>
	: true extends HasBrand<S, TAround, TDepth>
		? S extends { readonly shape: infer Shape }
			? { [K in keyof I]: K extends keyof Shape ? Branded<Shape[K], I[K], unknown, Less[TDepth]> : I[K] }
			: S extends { readonly _zod: { readonly def: infer D } }
				? D extends Wrapper
					?
							| Branded<D["innerType"], InputOf<D["innerType"], unknown>, AroundOf<S, TAround>, Less[TDepth]>
							| Extract<I, undefined | null>
					: D extends { readonly element: infer Item }
						? Array<Branded<Item, InputOf<Item, unknown>, unknown, Less[TDepth]>>
						: D extends { readonly options: ReadonlyArray<infer Option> }
							? Option extends unknown
								? Branded<Option, InputOf<Option, unknown>, AroundOf<S, TAround>, Less[TDepth]>
								: never
							: BrandedInside<S, D, I, TAround, TDepth>
				: I
		: I;

/** The rare kinds of schemas, and single values */
type BrandedInside<S, D, I, TAround, TDepth extends number> = D extends {
	readonly type: "record";
	valueType: infer Value;
}
	? { [K in keyof I]: Branded<Value, I[K], unknown, Less[TDepth]> }
	: D extends { readonly left: infer Left; readonly right: infer Right }
		? Branded<Left, InputOf<Left, unknown>, AroundOf<S, TAround>, Less[TDepth]> &
				Branded<Right, InputOf<Right, unknown>, AroundOf<S, TAround>, Less[TDepth]>
		: D extends { readonly items: infer Items; readonly rest: infer Rest }
			? {
					[K in keyof I]: number extends K
						? Branded<Rest, I[K], unknown, Less[TDepth]>
						: K extends keyof Items
							? Branded<Items[K], I[K], unknown, Less[TDepth]>
							: I[K];
				}
			: D extends { readonly getter: () => infer Later }
				? Branded<Later, I, AroundOf<S, TAround>, Less[TDepth]>
				: D extends { readonly type: "pipe" | "transform" | "map" | "set" }
					? // The result of one that converts is not in the message
						I
					: BrandedValue<I, NonNullable<ResultOf<S>>, NonNullable<ResultOf<TAround>>>;

/** `O`: the result of the value, `TAround`: with what is around it */
type BrandedValue<I, O, TAround> = unknown extends I
	? I
	: [BrandKey<TAround>] extends [never]
		? WithBrand<I, O>
		: [BrandKey<O>] extends [never]
			? WithBrand<I, TAround>
			: WithBrand<I, O & TAround>;

type WithBrand<I, O> = [I & Pick<O, BrandKey<O>>] extends [O] ? O : I & Pick<O, BrandKey<O>>;

/**
 * A value of the query as a hook of a server gets it, before numbers and texts are told apart: like `ReceivedOf`, but
 * `z.coerce.number()` is a number, because the server converts the text. What comes after it in a `pipe()` is not read
 */
export type QueryValueOf<S, TAround = unknown, TDepth extends number = 8> = TDepth extends 0
	? ReceivedOf<S>
	: S extends { readonly _zod: { readonly def: infer D } }
		? D extends { readonly type: "number" }
			? Branded<S, number, TAround>
			: D extends Wrapper
				?
						| QueryValueOf<D["innerType"], AroundOf<S, TAround>, Less[TDepth]>
						| (D extends { readonly type: "nullable" }
								? null
								: D extends { readonly type: "optional" }
									? undefined
									: never)
				: D extends { readonly element: infer Item }
					? Array<QueryValueOf<Item, unknown, Less[TDepth]>>
					: D extends { readonly options: ReadonlyArray<infer Option> }
						? Option extends unknown
							? QueryValueOf<Option, AroundOf<S, TAround>, Less[TDepth]>
							: never
						: D extends { readonly getter: () => infer Later }
							? QueryValueOf<Later, AroundOf<S, TAround>, Less[TDepth]>
							: [SidesOf<S>] extends [never]
								? ReceivedOf<S>
								: QuerySides<S, D, TDepth>
		: ReceivedOf<S>;

/** Those of a tuple can come in any number. A value of `.and()` has to fit to both sides; a text and a number never do */
type QuerySides<S, D, TDepth extends number> = D extends { readonly left: infer Left; readonly right: infer Right }
	? [QueryValueOf<Left, unknown, Less[TDepth]> & QueryValueOf<Right, unknown, Less[TDepth]>] extends [infer Both]
		? [Both] extends [never]
			? ReceivedOf<S>
			: Both
		: never
	: D extends { readonly items: ReadonlyArray<infer Item>; readonly rest: infer Rest }
		? Array<QueryValueOf<Item | (Rest extends null ? never : Rest), unknown, Less[TDepth]>>
		: never;

/** The type of a message that arrives: `WireOf` with the brands of its schema */
export type ReceivedOf<S> = Branded<S, WireOf<S>>;

/**
 * The type after validate(schema): what the schema accepts, and nothing of the service. What the schema returns is not in
 * the message, only its brands count. A schema that does not say what it accepts leaves the type before
 */
export type Validated<T, S> = unknown extends Accepted<S> ? T : Branded<S, Accepted<S>>;

// ─── Schema Input Types (carry SchemaLike values) ───

/**
 * Schema input for sync protocols (HTTP, gRPC Unary).
 * Maps operation IDs to optional request/response schemas.
 */
export type SyncSchemaInput = Record<
	string,
	{
		request?: SchemaLike;
		response?: SchemaLike;
	}
>;

/**
 * Schema input for async protocols (WebSocket, TCP, gRPC Stream).
 * Maps message/event types to schemas.
 */
export type AsyncSchemaInput = {
	clientMessages?: Record<string, SchemaLike>;
	serverMessages?: Record<string, SchemaLike>;
};

/**
 * Schema input for MQ operations (Publisher, Subscriber).
 * Maps topic names to payload schemas.
 */
export type MQSchemaInput = Record<string, SchemaLike>;

// ─── Type Inference Utilities ───

/**
 * Infer async messages type from schema input.
 * Every message has the type that its schema accepts.
 */
export type InferAsyncMessages<S extends AsyncSchemaInput> = {
	clientMessages: {
		[K in keyof S["clientMessages"]]: WireOf<S["clientMessages"][K]>;
	};
	serverMessages: {
		[K in keyof S["serverMessages"]]: WireOf<S["serverMessages"][K]>;
	};
	/** The same messages for the steps that receive them, with the brands of their schemas */
	received: {
		clientMessages: {
			[K in keyof S["clientMessages"]]: ReceivedOf<S["clientMessages"][K]>;
		};
		serverMessages: {
			[K in keyof S["serverMessages"]]: ReceivedOf<S["serverMessages"][K]>;
		};
	};
};

/**
 * Infer sync service definition from schema input.
 * Every request and response has the type that its schema accepts.
 */
export type InferSyncService<S extends SyncSchemaInput> = {
	[K in keyof S]: {
		request: S[K] extends { request: infer R } ? WireOf<R> : unknown;
		response: S[K] extends { response: infer R } ? WireOf<R> : unknown;
		/** The same messages for the steps that receive them, with the brands of their schemas */
		received: {
			request: S[K] extends { request: infer R } ? ReceivedOf<R> : unknown;
			response: S[K] extends { response: infer R } ? ReceivedOf<R> : unknown;
		};
	};
};

/**
 * Infer MQ topics type from schema input.
 * Every payload has the type that its schema accepts.
 */
export type InferMQTopics<S extends MQSchemaInput> = {
	[K in keyof S]: WireOf<S[K]>;
};

/** The topics as a Subscriber gets their payloads, with the brands of their schemas */
export type ReceivedMQTopics<S extends MQSchemaInput> = {
	[K in keyof S]: ReceivedOf<S[K]>;
};

// ─── Default Types for Loose Mode ───

/**
 * Default async messages type with index signatures for loose mode.
 * Used when no generic and no schema is provided.
 */
export type DefaultAsyncType = {
	clientMessages: Record<string, unknown>;
	serverMessages: Record<string, unknown>;
};

/**
 * Default sync operations type with index signature for loose mode.
 * Used when no generic and no schema is provided.
 */
export type DefaultSyncType = Record<string, { request: unknown; response: unknown }>;

// ─── Protocol Type Resolution ───

/**
 * Resolve async protocol type from generic parameter.
 *
 * Handles three cases:
 * 1. S = never (default, no schema) → DefaultAsyncType (loose mode with index signatures)
 * 2. S = AsyncSchemaInput (has SchemaLike values) → InferAsyncMessages<S>
 * 3. S = explicit type (backward compat) → S as-is
 */
export type ResolveAsyncType<S> = [S] extends [never]
	? DefaultAsyncType
	: S extends AsyncSchemaInput
		? InferAsyncMessages<S>
		: S;

/**
 * Resolve sync protocol type from generic parameter.
 *
 * Same three-case pattern as ResolveAsyncType.
 */
export type ResolveSyncType<S> = [S] extends [never]
	? DefaultSyncType
	: S extends SyncSchemaInput
		? InferSyncService<S>
		: S;
