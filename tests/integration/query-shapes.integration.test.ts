/**
 * T-25: the value of a query and its type say the same, for each way to write a schema. The tables of kinds below are
 * checked twice: by the compiler against the types of a hook, and by the test against the values that arrive.
 */

import { HttpProtocol, Server } from "testurio";
import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import * as mini from "zod/mini";
import { z as z3 } from "zod/v3";
import { call, HOST } from "../helpers/http-peers";
import { act, runCase } from "../helpers/run-case";

const flag = (value: unknown) => (value === "" ? undefined : value);
const annotated: z.ZodType<number> = z.number();
const coerceClaimed: z.ZodType<number> = z.coerce.number();

/** Each is asked with the text `5` */
const NUMBERS = {
	number: z.number(),
	int: z.int(),
	int32: z.int32(),
	optional: z.number().optional(),
	exact: z.exactOptional(z.number()),
	nonoptional: z.number().optional().nonoptional(),
	nullish: z.number().nullish(),
	default: z.number().default(1),
	prefault: z.number().prefault(1),
	readonly: z.number().readonly(),
	refine: z.number().refine((value) => value > 0),
	superRefine: z.number().superRefine(() => {}),
	overwrite: z.number().overwrite((value) => value + 1),
	brand: z.number().brand<"Page">(),
	meta: z.number().meta({ id: "ShapePage" }),
	annotated,
	annotatedOptional: annotated.optional(),
	custom: z.custom<number>((value) => typeof value === "number"),
	catch: z.number().catch(0),
	lazy: z.lazy(() => z.number()),
	lazyText: z.lazy(() => z.string()),
	and: z.number().and(z.number().min(2)),
	andCoerce: z.coerce.number().and(z.number()),
	andAny: z.any().and(z.number()),
	andAnyOptional: z.any().optional().and(z.number()),
	andUnknown: z.unknown().and(z.number()),
	unionAnnotated: z.union([annotated, z.literal("all")]),
	transform: z.number().transform(String),
	pipe: z.number().pipe(z.number().max(9)),
	pipeText: z.string().pipe(z.coerce.number()),
	transformText: z.string().transform(Number).pipe(z.number()),
	codec: z.codec(z.number(), z.string(), { decode: String, encode: Number }),
	codecText: z.codec(z.string(), z.number(), { decode: Number, encode: String }),
	coerce: z.coerce.number(),
	coerceRule: z.coerce.number().min(9),
	coerceText: z.coerce.string(),
	coerceOptional: z.coerce.number().optional(),
	coerceNullable: z.coerce.number().nullable(),
	coerceDefault: z.coerce.number().default(1),
	coerceCatch: z.coerce.number().catch(1),
	coerceBrand: z.coerce.number().brand<"Page">(),
	coerceOuterBrand: z.coerce.number().default(1).brand<"Page">(),
	coerceLazy: z.lazy(() => z.coerce.number()),
	coerceNumber: z.coerce.number<number>(),
	coerceString: z.coerce.number<string>(),
	coerceClaimed,
	coerceList: z.array(z.coerce.number().int()),
	coerceOrList: z.union([z.coerce.number(), z.array(z.coerce.number())]),
	coerceTuple: z.tuple([z.coerce.number()]).rest(z.coerce.number()),
	coerceFixed: z.union([z.coerce.number(), z.literal("all")]),
	coerceOrText: z.union([z.coerce.number(), z.string()]),
	coerceAndText: z.string().and(z.coerce.number()),
	coerceAndCoerce: z.coerce.number().and(z.coerce.number().min(2)),
	coerceAndUnknown: z.unknown().and(z.coerce.number()),
	coerceAndAny: z.any().and(z.coerce.number()),
	coerceTransform: z.coerce.number().transform(String),
	coerceOptionalPipe: z.coerce.number().optional().pipe(z.number().optional()),
	coercePipe: z.coerce.number().pipe(z.number().max(3)),
	preprocess: z.preprocess(flag, z.number()),
	preprocessOptional: z.preprocess(flag, z.number().optional()),
	preprocessOuter: z.preprocess(flag, z.number()).optional(),
	preprocessLazy: z.lazy(() => z.preprocess(flag, z.number())),
	preprocessUnion: z.union([z.boolean(), z.preprocess(flag, z.number())]),
	preprocessList: z.array(z.preprocess(flag, z.number())),
	preprocessPipe: z.preprocess(flag, z.number()).pipe(z.number()),
	transformFirst: z.transform(flag).pipe(z.number()),
	literal: z.literal(5),
	literals: z.literal([5, "all"]),
	enum: z.enum({ A: 5, B: 6 }),
	enumTexts: z.enum(["5", "6"]),
	union: z.union([z.number(), z.boolean()]),
	unionFixed: z.union([z.number(), z.literal("all")]),
	unionSame: z.union([z.number(), z.literal("5")]),
	unionText: z.union([z.number(), z.string()]),
	unionRule: z.union([z.number(), z.string().min(3)]),
	unionEmail: z.union([z.number(), z.email()]),
	unionTemplate: z.union([z.number(), z.templateLiteral(["v", z.number()])]),
	template: z.templateLiteral([z.number()]),
	list: z.array(z.number()),
	listOr: z.array(z.number()).or(z.number()),
	listAnnotated: z.array(annotated),
	listAnnotatedOptional: z.array(annotated).optional(),
	listText: z.array(z.string()),
	listMixed: z.array(z.union([z.number(), z.string().min(3)])),
	tuple: z.tuple([z.number()]).rest(z.number()),
	tupleMixed: z.tuple([z.number(), z.string()]),
	string: z.string(),
	any: z.any(),
	unknown: z.unknown(),
	json: z.json(),
	mini: mini.number(),
	miniOptional: mini.optional(mini.number()),
	miniText: mini.string(),
	miniFixed: mini.union([mini.number(), mini.literal("all")]),
	miniRule: mini.union([mini.number(), mini.string().check(mini.minLength(3))]),
	miniPreprocess: mini.pipe(mini.transform(flag), mini.number()),
	miniCoerce: mini.coerce.number().check(mini.minimum(9)),
	miniCoerceOptional: mini.optional(mini.coerce.number()),
	miniLazy: mini.lazy(() => mini.pipe(mini.transform(flag), mini.number())),
	miniList: mini.array(mini.number()),
};

const NUMBER_KINDS = {
	number: "number",
	int: "number",
	int32: "number",
	optional: "number",
	exact: "number",
	nonoptional: "number",
	nullish: "number",
	default: "number",
	prefault: "number",
	readonly: "number",
	refine: "number",
	superRefine: "number",
	overwrite: "number",
	brand: "number",
	meta: "number",
	annotated: "number",
	annotatedOptional: "number",
	custom: "number",
	catch: "number",
	lazy: "number",
	lazyText: "string",
	and: "number",
	andCoerce: "number",
	andAny: "string",
	andAnyOptional: "string",
	andUnknown: "number",
	unionAnnotated: "number",
	transform: "number",
	pipe: "number",
	pipeText: "string",
	transformText: "string",
	codec: "number",
	codecText: "string",
	coerce: "number",
	coerceRule: "number",
	coerceText: "string",
	coerceOptional: "number",
	coerceNullable: "number",
	coerceDefault: "number",
	coerceCatch: "number",
	coerceBrand: "number",
	coerceOuterBrand: "number",
	coerceLazy: "number",
	coerceNumber: "number",
	coerceString: "number",
	coerceClaimed: "number",
	coerceList: "number",
	coerceOrList: "number",
	coerceTuple: "number",
	coerceFixed: "number",
	coerceOrText: "string",
	coerceAndText: "string",
	coerceAndCoerce: "number",
	coerceAndUnknown: "number",
	coerceAndAny: "string",
	coerceTransform: "string",
	coerceOptionalPipe: "string",
	coercePipe: "string",
	preprocess: "string",
	preprocessOptional: "string",
	preprocessOuter: "string",
	preprocessLazy: "string",
	preprocessUnion: "string",
	preprocessList: "string",
	preprocessPipe: "string",
	transformFirst: "string",
	literal: "number",
	literals: "number",
	enum: "number",
	enumTexts: "string",
	union: "number",
	unionFixed: "number",
	unionSame: "string",
	unionText: "string",
	unionRule: "string",
	unionEmail: "string",
	unionTemplate: "number",
	template: "string",
	list: "number",
	listOr: "number",
	listAnnotated: "number",
	listAnnotatedOptional: "number",
	listText: "string",
	listMixed: "string",
	tuple: "number",
	tupleMixed: "string",
	string: "string",
	any: "string",
	unknown: "string",
	json: "string",
	mini: "number",
	miniOptional: "number",
	miniText: "string",
	miniFixed: "number",
	miniRule: "string",
	miniPreprocess: "string",
	miniCoerce: "number",
	miniCoerceOptional: "number",
	miniLazy: "string",
	miniList: "number",
} as const;

/** Each is asked with the text `true` */
const BOOLEANS = {
	boolean: z.boolean(),
	optional: z.boolean().optional(),
	default: z.boolean().default(false),
	catch: z.boolean().catch(false),
	lazy: z.lazy(() => z.boolean()),
	and: z.boolean().and(z.literal(true)),
	transform: z.boolean().transform(String),
	pipe: z.boolean().pipe(z.boolean()),
	codec: z.codec(z.boolean(), z.string(), { decode: String, encode: Boolean }),
	literal: z.literal(true),
	list: z.array(z.boolean()),
	unionFixed: z.union([z.boolean(), z.literal("auto")]),
	unionNumber: z.union([z.boolean(), z.number()]),
	unionCoerce: z.union([z.boolean(), z.coerce.number()]),
	unionText: z.union([z.boolean(), z.string()]),
	coerce: z.coerce.boolean(),
	preprocess: z.preprocess(flag, z.boolean()),
	stringbool: z.stringbool(),
	string: z.string(),
	enumTexts: z.enum(["true", "false"]),
	mini: mini.boolean(),
	miniPreprocess: mini.pipe(mini.transform(flag), mini.boolean()),
};

const BOOLEAN_KINDS = {
	boolean: "boolean",
	optional: "boolean",
	default: "boolean",
	catch: "boolean",
	lazy: "boolean",
	and: "boolean",
	transform: "boolean",
	pipe: "boolean",
	codec: "boolean",
	literal: "boolean",
	list: "boolean",
	unionFixed: "boolean",
	unionNumber: "boolean",
	unionCoerce: "boolean",
	unionText: "string",
	coerce: "string",
	preprocess: "string",
	stringbool: "string",
	string: "string",
	enumTexts: "string",
	mini: "boolean",
	miniPreprocess: "string",
} as const;

/** Schemas of zod 3, each asked with the text `5` */
const CLASSIC = {
	number: z3.number(),
	optional: z3.number().optional(),
	brand: z3.number().brand<"Page">(),
	refine: z3.number().refine((value) => value > 0),
	lazy: z3.lazy(() => z3.number()),
	union: z3.union([z3.number(), z3.literal("all")]),
	unionText: z3.union([z3.number(), z3.string()]),
	rule: z3.number().max(3),
	coerce: z3.coerce.number(),
	coerceRule: z3.coerce.number().int().min(9),
	coerceOptional: z3.coerce.number().optional(),
	coerceDefault: z3.coerce.number().default(1),
	coerceRefine: z3.coerce.number().refine((value) => value > 0),
	coerceBrand: z3.coerce.number().brand<"Page">(),
	coerceList: z3.array(z3.coerce.number()),
	coerceFixed: z3.union([z3.coerce.number(), z3.literal("all")]),
	coerceOrText: z3.union([z3.coerce.number(), z3.string()]),
	coerceText: z3.coerce.string(),
	preprocess: z3.preprocess(flag, z3.number()),
	string: z3.string(),
	list: z3.array(z3.number()),
	listOptional: z3.array(z3.number()).optional(),
	listText: z3.array(z3.string()),
	listUnion: z3.array(z3.union([z3.number(), z3.literal("all")])),
	listOr: z3.union([z3.number(), z3.array(z3.number())]),
	listOrText: z3.union([z3.number(), z3.array(z3.string())]),
};

const CLASSIC_KINDS = {
	number: "number",
	optional: "number",
	brand: "number",
	refine: "number",
	lazy: "number",
	union: "number",
	unionText: "string",
	rule: "number",
	coerce: "number",
	coerceRule: "number",
	coerceOptional: "number",
	coerceDefault: "number",
	coerceRefine: "number",
	coerceBrand: "number",
	coerceList: "number",
	coerceFixed: "number",
	coerceOrText: "string",
	coerceText: "string",
	// Its type names only the result, a number
	preprocess: "number",
	string: "string",
	list: "number",
	listOptional: "number",
	listText: "string",
	listUnion: "number",
	listOr: "number",
	listOrText: "string",
} as const;

/** Each is asked with the texts `5` and `6` */
const LISTS = {
	list: z.array(z.number()),
	optional: z.array(z.number()).optional(),
	annotated: z.array(annotated),
	annotatedOptional: z.array(annotated).optional(),
	or: z.array(z.number()).or(z.number()),
	least: z.array(z.number()).min(2),
	pair: z.tuple([z.number(), z.number()]),
	fixed: z.array(z.union([z.number(), z.literal("all")])),
	text: z.array(z.string()),
	mixed: z.array(z.union([z.number(), z.string()])),
	any: z.array(z.any()),
	coerce: z.array(z.coerce.number()),
	coerceOptional: z.array(z.coerce.number().min(9)).optional(),
	coercePair: z.tuple([z.coerce.number(), z.coerce.number()]),
	coerceOr: z.union([z.number(), z.array(z.coerce.number())]),
	preprocess: z.array(z.preprocess(flag, z.number())),
};
const CLASSIC_LISTS = {
	classic: z3.array(z3.number()),
	classicOptional: z3.array(z3.number()).optional(),
	classicLeast: z3.array(z3.number()).min(2),
	classicPair: z3.tuple([z3.number(), z3.number()]),
	classicFixed: z3.array(z3.union([z3.number(), z3.literal("all")])),
	classicText: z3.array(z3.string()),
	classicCoerce: z3.array(z3.coerce.number()),
	classicOrText: z3.union([z3.number(), z3.array(z3.string())]),
};

const LIST_KINDS = {
	list: "number",
	optional: "number",
	annotated: "number",
	annotatedOptional: "number",
	or: "number",
	least: "number",
	pair: "number",
	fixed: "number",
	text: "string",
	mixed: "string",
	any: "string",
	coerce: "number",
	coerceOptional: "number",
	coercePair: "number",
	coerceOr: "number",
	preprocess: "string",
} as const;
const CLASSIC_LIST_KINDS = {
	classic: "number",
	classicOptional: "number",
	classicLeast: "number",
	classicPair: "number",
	classicFixed: "number",
	classicText: "string",
	classicCoerce: "number",
	classicOrText: "string",
} as const;

/** Which of the two a value of the type can be. One that is sent more than once is not asked for */
type Kinds<TQuery, TText, TValue> = {
	readonly [K in keyof TQuery]-?: KindOf<Exclude<TQuery[K], readonly unknown[]>, TText, TValue>;
};
type KindOf<T, TText, TValue> =
	| ([T & TText] extends [never] ? never : "string")
	| ([T & TValue] extends [never] ? never : TValue extends number ? "number" : "boolean");

/** The same for the items of a list */
type ItemKinds<TQuery> = {
	readonly [K in keyof TQuery]-?: KindOf<Extract<TQuery[K], readonly unknown[]>[number], "5", 5>;
};

const requestWith = <Q extends z.ZodType>(query: Q) =>
	z.object({ method: z.literal("GET"), path: z.literal("/f"), query });
const response = z.object({ code: z.literal(200) });
const numbers = { find: { request: requestWith(z.object(NUMBERS)), response } };
const booleans = { find: { request: requestWith(z.object(BOOLEANS)), response } };
const classicWith = <Q extends z3.ZodTypeAny>(query: Q) =>
	z3.object({ method: z3.literal("GET"), path: z3.literal("/f"), query });
const classic = { find: { request: classicWith(z3.object(CLASSIC)), response } };
const lists = {
	find: { request: requestWith(z.object(LISTS)), response },
	classic: { request: classicWith(z3.object(CLASSIC_LISTS)).extend({ path: z3.literal("/c") }), response },
};
const listenAddress = { host: HOST, port: 0 };

/** Without the automatic check, because some of the schemas refuse the value on purpose */
const validation = { validateRequests: false };

const queryOf = (names: object, text: string) =>
	Object.keys(names)
		.map((name) => `${name}=${text}`)
		.join("&");
const kindsOf = (query: object) =>
	Object.fromEntries(Object.entries(query).map(([name, value]) => [name, typeof value]));

describe("T-25: a value of the query and its type", () => {
	it("T-25: numbers", async () => {
		const server = new Server("s", { protocol: new HttpProtocol({ schema: numbers }), listenAddress, validation });
		let seen = {};
		const result = await runCase([server], (test) => {
			test
				.use(server)
				.onRequest("find")
				.assert(({ query }) => {
					const kinds: Kinds<typeof query, "5", 5> = NUMBER_KINDS;
					seen = { of: kinds, values: kindsOf(query) };
				})
				.mockResponse(() => ({ code: 200 }));
			act(test, () => call({ port: server.address.port, path: `/f?${queryOf(NUMBERS, "5")}` }));
		});
		expect(result.error).toBeUndefined();
		expect(seen).toEqual({ of: NUMBER_KINDS, values: NUMBER_KINDS });
	});

	it("T-25: booleans", async () => {
		const server = new Server("s", { protocol: new HttpProtocol({ schema: booleans }), listenAddress, validation });
		let seen = {};
		const result = await runCase([server], (test) => {
			test
				.use(server)
				.onRequest("find")
				.assert(({ query }) => {
					const kinds: Kinds<typeof query, "true", true> = BOOLEAN_KINDS;
					seen = { of: kinds, values: kindsOf(query) };
				})
				.mockResponse(() => ({ code: 200 }));
			act(test, () => call({ port: server.address.port, path: `/f?${queryOf(BOOLEANS, "true")}` }));
		});
		expect(result.error).toBeUndefined();
		expect(seen).toEqual({ of: BOOLEAN_KINDS, values: BOOLEAN_KINDS });
	});

	it("T-25: schemas of zod 3", async () => {
		const server = new Server("s", { protocol: new HttpProtocol({ schema: classic }), listenAddress, validation });
		let seen = {};
		const result = await runCase([server], (test) => {
			test
				.use(server)
				.onRequest("find")
				.assert(({ query }) => {
					const kinds: Kinds<typeof query, "5", 5> = CLASSIC_KINDS;
					seen = { of: kinds, values: kindsOf(query) };
				})
				.mockResponse(() => ({ code: 200 }));
			act(test, () => call({ port: server.address.port, path: `/f?${queryOf(CLASSIC, "5")}` }));
		});
		expect(result.error).toBeUndefined();
		expect(seen).toEqual({ of: CLASSIC_KINDS, values: CLASSIC_KINDS });
	});

	it("T-25: lists with more than one value, also of zod 3", async () => {
		const server = new Server("s", { protocol: new HttpProtocol({ schema: lists }), listenAddress, validation });
		const seen: object[] = [];
		const itemsOf = (query: object) =>
			Object.fromEntries(
				Object.entries(query).map(([name, items]) => [name, [...new Set([items].flat().map((item) => typeof item))]])
			);
		const result = await runCase([server], (test) => {
			const mock = test.use(server);
			mock
				.onRequest("find")
				.assert(({ query }) => {
					const kinds: ItemKinds<typeof query> = LIST_KINDS;
					seen.push(kinds, itemsOf(query));
				})
				.mockResponse(() => ({ code: 200 }));
			mock
				.onRequest("classic")
				.assert(({ query }) => {
					const kinds: ItemKinds<typeof query> = CLASSIC_LIST_KINDS;
					seen.push(kinds, itemsOf(query));
				})
				.mockResponse(() => ({ code: 200 }));
			act(test, async () => {
				const port = server.address.port;
				await call({ port, path: `/f?${queryOf(LISTS, "5")}&${queryOf(LISTS, "6")}` });
				await call({ port, path: `/c?${queryOf(CLASSIC_LISTS, "5")}&${queryOf(CLASSIC_LISTS, "6")}` });
			});
		});
		expect(result.error).toBeUndefined();
		const inLists = (kinds: object) => Object.fromEntries(Object.entries(kinds).map(([name, kind]) => [name, [kind]]));
		expect(seen).toEqual([LIST_KINDS, inLists(LIST_KINDS), CLASSIC_LIST_KINDS, inLists(CLASSIC_LIST_KINDS)]);
	});

	it("T-25: a field that both sides of and() have", async () => {
		const [number, any] = [z.object({ a: z.number() }), z.object({ a: z.any() })];
		const either = z.object({ a: z.union([z.number(), z.string()]) });
		const inOrders = {
			numberAny: z.object({ query: number.and(any) }),
			anyNumber: z.object({ query: any.and(number) }),
			numberEither: z.object({ query: number.and(either) }),
			eitherNumber: z.object({ query: either.and(number) }),
		};
		const operation = <P extends string, Q extends z.ZodRawShape>(path: P, { shape }: z.ZodObject<Q>) => ({
			request: z.object({ method: z.literal("GET"), path: z.literal(path), ...shape }),
			response,
		});
		const schema = {
			numberAny: operation("/1", inOrders.numberAny),
			anyNumber: operation("/2", inOrders.anyNumber),
			numberEither: operation("/3", inOrders.numberEither),
			eitherNumber: operation("/4", inOrders.eitherNumber),
		};
		const server = new Server("s", { protocol: new HttpProtocol({ schema }), listenAddress });
		const seen: unknown[] = [];
		const result = await runCase([server], (test) => {
			const mock = test.use(server);
			const OK = () => ({ code: 200 }) as const;
			mock
				.onRequest("numberAny")
				.assert(({ query }) => {
					expectTypeOf(query.a).toEqualTypeOf<string | string[]>();
					seen.push(query.a);
				})
				.mockResponse(OK);
			mock
				.onRequest("anyNumber")
				.assert(({ query }) => {
					expectTypeOf(query.a).toEqualTypeOf<string | string[]>();
					seen.push(query.a);
				})
				.mockResponse(OK);
			mock
				.onRequest("numberEither")
				.assert(({ query }) => {
					expectTypeOf(query.a).toEqualTypeOf<number>();
					seen.push(query.a);
				})
				.mockResponse(OK);
			mock
				.onRequest("eitherNumber")
				.assert(({ query }) => {
					expectTypeOf(query.a).toEqualTypeOf<number>();
					seen.push(query.a);
				})
				.mockResponse(OK);
			act(test, async () => {
				for (const path of ["/1", "/2", "/3", "/4"]) await call({ port: server.address.port, path: `${path}?a=5` });
			});
		});
		expect(result.error).toBeUndefined();
		expect(seen).toEqual(["5", "5", 5, 5]);
	});

	it("T-25: a query that is itself optional, converted or a part of and()", async () => {
		const page = z.object({ page: z.number() });
		const schema = {
			and: {
				request: requestWith(page.and(z.object({ all: z.boolean() }))),
				response,
			},
			transform: {
				request: requestWith(page.transform(({ page: first }) => ({ first }))).extend({ path: z.literal("/t") }),
				response,
			},
			optional: {
				request: requestWith(page.extend({ page: annotated }).optional()).extend({ path: z.literal("/o") }),
				response,
			},
		};
		const server = new Server("s", { protocol: new HttpProtocol({ schema }), listenAddress });
		const seen: unknown[] = [];
		const result = await runCase([server], (test) => {
			const mock = test.use(server);
			const OK = () => ({ code: 200 }) as const;
			mock
				.onRequest("and")
				.assert(({ query }) => {
					expectTypeOf(query.page).toEqualTypeOf<number>();
					expectTypeOf(query.all).toEqualTypeOf<boolean>();
					seen.push(query);
				})
				.validate()
				.mockResponse(OK);
			mock
				.onRequest("transform")
				.assert(({ query }) => {
					expectTypeOf(query.page).toEqualTypeOf<number>();
					seen.push(query);
				})
				.validate()
				.mockResponse(OK);
			mock
				.onRequest("optional")
				.assert(({ query }) => {
					expectTypeOf(query?.page).toEqualTypeOf<number | undefined>();
					seen.push(query);
				})
				.mockResponse(OK);
			act(test, async () => {
				for (const path of ["/f?page=5&all=true", "/t?page=5", "/o?page=5"]) {
					await call({ port: server.address.port, path });
				}
			});
		});
		expect(result.error).toBeUndefined();
		expect(seen).toEqual([{ page: 5, all: true }, { page: 5 }, { page: 5 }]);
	});
});
