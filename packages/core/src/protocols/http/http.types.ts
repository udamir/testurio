/**
 * HTTP Protocol Types
 *
 * Type definitions specific to the HTTP protocol.
 *
 * @example Service Definition
 * ```typescript
 * interface MyHttpService {
 *   getUsers: {
 *     request: { method: "GET"; path: "/users"; body?: never };
 *     response: { code: 200; body: User[] };
 *   };
 *   createUser: {
 *     request: { method: "POST"; path: "/users"; body: CreateUserPayload };
 *     response: { code: 201; body: User };
 *   };
 * }
 * ```
 *
 * @example Usage
 * ```typescript
 * const server = new Server('backend', {
 *   protocol: new HttpProtocol<MyHttpService>(),
 *   listenAddress: { host: 'localhost', port: 3000 },
 * });
 *
 * // In a test case
 * test.use(server).onRequest('getUsers', { method: 'GET', path: '/users' }).mockResponse(() => ({
 *   code: 200,
 *   body: [{ id: 1, name: 'John' }]
 * }));
 * ```
 */

import type { QueryValueOf, ReceivedOf, SyncSchemaInput, WireOf } from "../../validation/validation.types";
import type { ReceivedSide, SyncOperation, SyncRequestOptions } from "../base";

// =============================================================================
// Path Template Types
// =============================================================================

/**
 * Expand path template to accept concrete values
 * Replaces {param} segments with ${string}
 *
 * @example
 * ExpandPath<"/users/{id}"> = `/users/${string}`
 * ExpandPath<"/users/{id}/posts/{postId}"> = `/users/${string}/posts/${string}`
 * ExpandPath<"/health"> = "/health"
 */
export type ExpandPath<T extends string> = T extends `${infer Prefix}{${infer _Param}}/${infer Rest}`
	? `${Prefix}${string}/${ExpandPath<Rest>}`
	: T extends `${infer Prefix}{${infer _Param}}`
		? `${Prefix}${string}`
		: T;

/**
 * Check if path has parameters
 */
export type HasPathParams<T extends string> = T extends `${string}{${string}}${string}` ? true : false;

/**
 * Transform HTTP request type to expand path templates
 */
export type ExpandHttpRequest<T> = T extends { path: string }
	? { [K in keyof T]: K extends "path" ? ExpandPath<T[K] & string> : T[K] }
	: T;

/**
 * Extract path parameter names as union type
 */
export type ExtractPathParamNames<T extends string> = T extends `${string}{${infer Param}}/${infer Rest}`
	? Param | ExtractPathParamNames<Rest>
	: T extends `${string}{${infer Param}}`
		? Param
		: never;

/**
 * Extract path parameters as typed object
 */
export type ExtractPathParams<T extends string> =
	ExtractPathParamNames<T> extends never ? Record<string, never> : { [K in ExtractPathParamNames<T>]: string };

/**
 * Make headers flexible - preserve user-defined header keys for autocomplete,
 * but also allow any string key at runtime (HTTP headers are dynamic).
 *
 * @example
 * ```typescript
 * type T = WithFlexibleHeaders<{ headers?: { Authorization: string } }>;
 * //   ^? { headers?: { Authorization: string } & HttpHeaders }
 * ```
 */
export type WithFlexibleHeaders<T> = T extends { headers?: infer H }
	? Omit<T, "headers"> & { headers?: H & HttpHeaders }
	: T;

/**
 * Add required params to request based on path template.
 * Used for server handlers where params are always populated by the adapter.
 * Also makes headers flexible to allow any string key alongside defined keys.
 *
 * @example
 * ```typescript
 * type T = WithRequiredParams<{ method: "GET"; path: "/users/{id}" }>;
 * //   ^? { method: "GET"; path: `/users/${string}`; params: { id: string } }
 * ```
 */
export type WithRequiredParams<T> = T extends { path: infer P extends string }
	? ExtractPathParamNames<P> extends never
		? WithFlexibleHeaders<ExpandHttpRequest<T>>
		: WithFlexibleHeaders<ExpandHttpRequest<T>> & { params: ExtractPathParams<P> }
	: WithFlexibleHeaders<T>;

/** What every operation of a service needs. Interfaces and type literals fit. */
export interface HttpOperation {
	request: { method: string; path: string };
	response: { code: number };
}

/** The service of an HttpProtocol: an operation for each name, or a schema */
export type HttpService<S> = { [K in keyof S]: S[K] extends SyncSchemaInput[string] ? S[K] : HttpOperation };

/** A class of the platform; never in a project without the types of Node or of the DOM */
type PlatformClass<K extends string> = typeof globalThis extends { readonly [P in K]: { prototype: infer T } }
	? T
	: never;

/** Whether a body has the class, also when the project does not know it */
type IsA<TBody, TClass> = [TClass] extends [never] ? false : TBody extends TClass ? true : false;

/**
 * The value of a body on the side that receives it. A client or a mock wrote one of the platform. One without any
 * bytes arrives as undefined; only a FormData always has some.
 */
type ReceivedBody<T> = unknown extends T
	? T
	: T extends Uint8Array
		? // A Buffer arrives as plain bytes
			T extends { readUInt8: unknown }
			? Uint8Array
			: T
		: IsA<T, PlatformClass<"FormData">> extends true
			? Uint8Array
			: IsA<T, PlatformClass<"URLSearchParams">> extends true
				? string | undefined
				: // Their Content-Type decides
					IsA<T, PlatformClass<"Blob"> | PlatformClass<"ReadableStream">> extends true
					? unknown
					: IsA<T, ArrayBuffer | ArrayBufferView> extends true
						? Uint8Array | undefined
						: T;

/** A message as it is received. One without a body of the platform stays as it is. */
type Received<T> = T extends { body?: infer B }
	? [Extract<B, PlatformBody>] extends [never]
		? T
		: { [K in keyof T]: K extends "body" ? ReceivedBody<T[K]> : T[K] }
	: T;

/** A body that does not arrive as it was written */
type PlatformBody =
	| PlatformClass<"FormData">
	| PlatformClass<"URLSearchParams">
	| PlatformClass<"Blob">
	| PlatformClass<"ReadableStream">
	| ArrayBuffer
	| ArrayBufferView;

/** A value as text, the only form in which a query and headers arrive: a text, or a list when its name comes more than once */
type ReceivedText<T> = unknown extends T
	? string | string[]
	: T extends ReadonlyArray<infer E>
		? ReceivedText<E> | Array<ReceivedText<E>>
		: T extends number | boolean | bigint
			? `${T}`
			: T;

/**
 * A value of the query in a hook: a number or a boolean where the service says so, also in a list, and a text everywhere
 * else. What takes any text as well gets the text.
 */
type ReceivedQueryValue<T> = unknown extends T
	? ReceivedText<T>
	: string extends T
		? string | (Extract<T, ReadonlyArray<unknown>> extends never ? never : string[]) | Extract<T, undefined | null>
		: T extends number | boolean
			? T
			: T extends ReadonlyArray<infer E>
				? ReceivedQueryValue<E> | Array<ReceivedQueryValue<E>>
				: ReceivedText<T>;

/** The query and the headers as they arrive. `TSent`: also the values that a client writes. `TSchema`: of the request */
type WithArrived<T, TSent extends boolean, TSchema = unknown> = T extends { query?: unknown } | { headers?: unknown }
	? {
			[K in keyof T]: K extends "query"
				? QueryAsArrived<T[K], TSent, TSchema>
				: K extends "headers"
					? Texts<T[K], TSent>
					: T[K];
		}
	: T;
type QueryAsArrived<T, TSent extends boolean, TSchema> = T extends object
	? {
			[K in keyof T]:
				| ReceivedQueryValue<IsOpen<T[K]> extends true ? NamedValue<TSchema, K, T[K]> : T[K]>
				| (TSent extends true ? T[K] : never);
		}
	: T;
/** It takes everything or any text, or the items of the list do. The schema can say more, see `NamedValue` */
type IsOpen<T> = string extends T ? true : string extends ItemOf<T> ? true : false;
type ItemOf<T> = T extends ReadonlyArray<infer E> ? E : never;
/**
 * A value of the query as its schema names it, `T` when it cannot be found: a number for `z.coerce.number()`, which
 * accepts everything, and for `z.ZodType<number>`, of which zod knows only the result
 */
type NamedValue<TSchema, K, T> = TSchema extends { readonly shape: { readonly query: infer Q } } ? FieldOf<Q, K, T> : T;
type FieldOf<Q, K, T> = Q extends { readonly shape: infer Shape }
	? K extends keyof Shape
		? QueryValueOf<Shape[K]>
		: T
	: Q extends { readonly _zod: { readonly def: { readonly innerType: infer Inner } } }
		? FieldOf<Inner, K, T>
		: T;
type Texts<T, TSent extends boolean> = T extends object
	? { [K in keyof T]: ReceivedText<T[K]> | (TSent extends true ? T[K] : never) }
	: T;

/** A request as a server gets it: a value of the query is a number, a boolean or a text, one of the headers a text */
type ReceivedRequest<T, TSchema = unknown> = WithArrived<Received<T>, false, TSchema>;

/** A request that a proxy sends on: as it came, as a client writes it, or a mixture of both */
type ForwardedRequest<T> = WithArrived<T | Received<T>, true>;

/** `z.coerce` accepts everything, but a query can only send these values */
type SentQuery<T> = T extends { query?: unknown }
	? { [K in keyof T]: K extends "query" ? QueryValues<T[K]> : T[K] }
	: T;
type QueryValues<T> = T extends object ? { [K in keyof T]: unknown extends T[K] ? HttpQuery[string] : T[K] } : T;

/** Any header may be added. With `TMissing` one of the service may be missing. */
type ChangedHeaders<T, TMissing extends boolean> = {
	[K in keyof T]: K extends "headers" ? (TMissing extends true ? Partial<T[K]> : T[K]) & HttpHeaders : T[K];
};

/** A response whose headers may be missing can lack each of them, one with declared headers has them */
type ChangedResponse<T> = T extends { headers: object } ? ChangedHeaders<T, false> : ChangedHeaders<T, true>;

/** What a proxy may send on: a message as it came or as its sender writes it, also with changed headers */
interface ForwardedMessages<TRequest, Res> {
	/** No header of a request is certain before it is checked, also when the service declares it */
	request: ChangedHeaders<ExpandHttpRequest<TRequest>, true>;
	response: ChangedResponse<Res | Received<Res>>;
}

/**
 * Transform an HTTP service definition for type-safe path handling.
 * - `request`: Client perspective - expanded path, no params
 * - `serverRequest`: Server perspective - expanded path, required params, values of the query with their types, texts in
 *   the headers
 * - `response`: What a client gets, `responses`: What a mock returns
 * - `forwarded`: What `transform()` and `proxy()` may return besides them
 *
 * This transformation happens at the protocol level, keeping
 * component types protocol-agnostic.
 *
 * @example
 * ```typescript
 * interface MyApi {
 *   getUser: {
 *     request: { method: "GET"; path: "/users/{id}" };
 *     response: { code: 200; body: User };
 *   };
 * }
 *
 * type Transformed = TransformHttpService<MyApi>;
 * // {
 * //   getUser: {
 * //     request: { method: "GET"; path: `/users/${string}` };
 * //     serverRequest: { method: "GET"; path: `/users/${string}`; params: { id: string } };
 * //     response: { code: 200; body: User };
 * //   };
 * // }
 * ```
 */
export type TransformHttpService<S> = {
	[K in keyof S]: S[K] extends { request: infer R; response: infer Res }
		? {
				request: ExpandHttpRequest<R>;
				serverRequest: WithRequiredParams<ReceivedRequest<ReceivedSide<S[K], "request", R>>>;
				response: Received<ReceivedSide<S[K], "response", Res>>;
				responses: Res;
				forwarded: ForwardedMessages<WithFlexibleHeaders<ForwardedRequest<R>>, Res>;
			}
		: S[K];
};

/** A request of a schema in a server hook: with the path parameters, unless the schema describes them itself */
type SchemaServerRequest<T> = T extends { path: infer P extends string }
	? "params" extends keyof T
		? ExpandHttpRequest<T>
		: ExtractPathParamNames<P> extends never
			? ExpandHttpRequest<T>
			: ExpandHttpRequest<T> & { params: ExtractPathParams<P> }
	: T;

/**
 * The service of a schema, with the same handling of path templates as `TransformHttpService`:
 * `path: z.literal("/users/{id}")` stands for every path that fits.
 */
export type HttpServiceOfSchema<S extends SyncSchemaInput> = {
	[K in keyof S]: {
		request: ExpandHttpRequest<SentQuery<WireOf<S[K]["request"]>>>;
		serverRequest: SchemaServerRequest<ReceivedRequest<ReceivedOf<S[K]["request"]>, S[K]["request"]>>;
		response: Received<ReceivedOf<S[K]["response"]>>;
		responses: WireOf<S[K]["response"]>;
		forwarded: ForwardedMessages<ForwardedRequest<WireOf<S[K]["request"]>>, WireOf<S[K]["response"]>>;
	};
};

// =============================================================================
// HTTP Request/Response Types
// =============================================================================

/**
 * HTTP headers type - allows any string key (case-insensitive at runtime).
 * An array is one header line for each value. In received headers only `set-cookie` is an array.
 */
export type HttpHeaders = Record<string, string | string[] | undefined>;

/** Values of a query. A list is sent as one pair for each value, undefined is not sent. */
export type HttpQuery = Record<string, string | number | boolean | Array<string | number | boolean> | undefined>;

/**
 * HTTP-specific request options
 */
export interface HttpRequestOptions extends SyncRequestOptions {
	/** HTTP method (GET, POST, PUT, DELETE, etc.) */
	method: string;
	/** URL path */
	path: string;
	/** Query as a text (without leading ?) or as an object of values */
	query?: string | HttpQuery;
	/** Request headers (any string key, case-insensitive at runtime) */
	headers?: HttpHeaders;
	/** Request body (HTTP-specific alias for payload) */
	body?: unknown;
}

/**
 * HTTP Request type for sync protocols (runtime type)
 */
export interface HttpRequest<TBody = unknown> {
	/** HTTP method (GET, POST, PUT, DELETE, etc.) */
	method: string;
	/** Request path */
	path: string;
	/** Extracted path parameters (e.g., { id: "123" } from /users/{id}) */
	params?: Record<string, string>;
	/** Request headers (any string key, case-insensitive at runtime) */
	headers?: HttpHeaders;
	/** Values of the query, all as texts. A name that comes more than once has a list. */
	query?: Record<string, string | string[]>;
	/** Request body */
	body?: TBody;
}

/**
 * HTTP Response type for sync protocols
 */
export interface HttpResponse<TBody = unknown> {
	/** HTTP status code */
	code: number;
	/** Response headers (any string key, case-insensitive at runtime) */
	headers?: HttpHeaders;
	/** Response body */
	body?: TBody;
}

// =============================================================================
// Loose Mode Support (Flexible Protocol Types)
// =============================================================================

/**
 * Default HTTP operations - allows any string key (loose mode)
 * When HttpProtocol is used without type parameter, this allows
 * any operation ID with standard HttpRequest/HttpResponse types.
 *
 * @example
 * ```typescript
 * // Loose mode - any operation ID is valid
 * const client = new Client('api', {
 *   protocol: new HttpProtocol(),  // No type parameter
 *   targetAddress: { host: 'localhost', port: 3000 },
 * });
 *
 * // Any string works as operation ID
 * api.request('anyOperation', { method: 'GET', path: '/any' });
 * api.onResponse('anyOperation').assert((res) => res.code === 200);
 * ```
 */
export interface DefaultHttpOperations {
	[key: string]: SyncOperation<HttpRequest, HttpResponse>;
}

/**
 * HTTP Service definition - maps operation IDs to HTTP operations
 *
 * @template T - Service definition type
 *   - If T has index signature: loose mode (any string key)
 *   - If T has specific keys: strict mode (only defined keys)
 *
 * Uses mapped type `[K in keyof T]:` which does NOT require T to have
 * an index signature - it only maps over the actual keys of T.
 *
 * @example
 * ```typescript
 * // Strict mode - specific keys only, no index signature required
 * interface MyApi {
 *   getUsers: { request: {...}; response: {...} };
 * }
 * type Strict = HttpOperations<MyApi>; // { getUsers: SyncOperation }
 * ```
 */
export type HttpOperations<T = object> = {
	[K in keyof T]: SyncOperation<HttpRequest, HttpResponse>;
};
