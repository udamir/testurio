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

import type { InferSyncService, SyncSchemaInput } from "../../validation/validation.types";
import type { SyncOperation, SyncRequestOptions } from "../base";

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
	? [B, ReceivedBody<B>] extends [ReceivedBody<B>, B]
		? T
		: { [K in keyof T]: K extends "body" ? ReceivedBody<T[K]> : T[K] }
	: T;

/**
 * Transform an HTTP service definition for type-safe path handling.
 * - `request`: Client perspective - expanded path, no params
 * - `serverRequest`: Server perspective - expanded path, required params
 * - `response`: What a client gets, `responses`: What a mock returns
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
				serverRequest: WithRequiredParams<Received<R>>;
				response: Received<Res>;
				responses: Res;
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
	[K in keyof S]: InferSyncService<S>[K] extends { request: infer R; response: infer Res }
		? {
				request: ExpandHttpRequest<R>;
				serverRequest: SchemaServerRequest<Received<R>>;
				response: Received<Res>;
				responses: Res;
			}
		: never;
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
