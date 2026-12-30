/**
 * Sync Server Types
 *
 * Type extraction helpers for sync server step builders.
 * All types are extracted from the protocol type A which contains
 * the service definition via __types.service.
 *
 * Supports both loose mode (no type parameter) and strict mode (with type parameter):
 * - Loose mode: Returns protocol's raw request/response types (e.g., HttpRequest, HttpResponse)
 * - Strict mode: Returns typed request/response from service definition
 */

import type {
	FailedAnswer,
	IsSyncLooseMode,
	ProtocolRequestOptions,
	ProtocolService,
	ReceivedSide,
	WithStatus,
} from "../../protocols/base";

/**
 * Extract protocol's raw request type (for loose mode fallback).
 * Uses $request phantom type from ISyncProtocol.
 */
type ProtocolRawRequest<A> = A extends { $request: infer R } ? R : unknown;

/**
 * Extract protocol's raw response type (for loose mode fallback).
 * Uses $response phantom type from ISyncProtocol.
 */
type ProtocolRawResponse<A> = A extends { $response: infer R } ? R : unknown;

/**
 * Extract server request type from protocol.
 * For servers, we want the full request object (not just body):
 * - HTTP: Full request with body, query, params, headers
 * - gRPC: Request payload directly
 *
 * In loose mode (no type parameter on protocol):
 * - Returns protocol's raw request type (e.g., HttpRequest)
 *
 * In strict mode (with type parameter):
 * - Checks for `serverRequest` first (server-specific type with required params)
 * - Falls back to `request` for protocols without server-specific types
 *
 * @template A - Protocol type
 * @template K - Operation/method key
 */
export type ExtractServerRequest<A, K> =
	IsSyncLooseMode<ProtocolService<A>> extends true
		? ProtocolRawRequest<A>
		: K extends keyof ProtocolService<A>
			? ProtocolService<A>[K] extends { serverRequest: infer R }
				? R
				: ProtocolService<A>[K] extends { request: infer R }
					? ReceivedSide<ProtocolService<A>[K], "request", R>
					: ProtocolService<A>[K]
			: ProtocolRawRequest<A>;

/**
 * Extract server response type from protocol.
 *
 * In loose mode (no type parameter on protocol):
 * - Returns protocol's raw response type (e.g., HttpResponse)
 *
 * In strict mode (with type parameter):
 * - Returns the typed response from service definition. `responses` is what a server may write when the other
 *   side reads it as another value.
 * - Protocol-specific response wrapping should be defined in service definition
 *
 * @template A - Protocol type
 * @template K - Operation/method key
 */
export type ExtractServerResponse<A, K> =
	IsSyncLooseMode<ProtocolService<A>> extends true
		? ProtocolRawResponse<A>
		: K extends keyof ProtocolService<A>
			? ProtocolService<A>[K] extends { responses: infer R }
				? R
				: ProtocolService<A>[K] extends { response: infer R }
					? R
					: ProtocolService<A>[K]
			: ProtocolRawResponse<A>;

/** The response of a backend, for the hooks of a proxy. As a client gets it: a mock may write it in another way. */
export type ProxyResponse<A, K> = WithStatus<
	A,
	IsSyncLooseMode<ProtocolService<A>> extends true
		? ProtocolRawResponse<A>
		: K extends keyof ProtocolService<A>
			? ProtocolService<A>[K] extends { response: infer R }
				? ReceivedSide<ProtocolService<A>[K], "response", R>
				: ExtractServerResponse<A, K>
			: ProtocolRawResponse<A>
>;

/** What a mock may return */
export type MockAnswer<A, K> = WithStatus<A, ExtractServerResponse<A, K>> | FailedAnswer<A>;

/** What the protocol allows a proxy to send on besides the messages of the service */
type Forwarded<A, K, TSide extends "request" | "response"> = K extends keyof ProtocolService<A>
	? ProtocolService<A>[K] extends { forwarded: { [P in TSide]: infer R } }
		? R
		: never
	: never;

/** The request that `transform()` and `proxy()` may send on, when it can differ from the one that the hooks get */
export type ProxyRequest<A, K> =
	IsSyncLooseMode<ProtocolService<A>> extends true
		? never
		: K extends keyof ProtocolService<A>
			? (ProtocolService<A>[K] extends { request: infer R } ? R : never) | Forwarded<A, K, "request">
			: never;

/** The response that `transform()` and `proxy()` may return: also as a mock writes it */
export type ProxyAnswer<A, K> = WithStatus<A, ExtractServerResponse<A, K> | Forwarded<A, K, "response">>;

/** Which requests a hook takes, besides its operation */
export interface ServerHookMatcher<TRequest> {
	/** Return true to take the request. It must not be async. */
	matcher?: (request: TRequest) => boolean;
}

/** Also where the options of the protocol may have any name */
type NoWait = { strictOrder?: never };

/**
 * Further arguments of the hooks of a server. Method and path of HTTP can only be missing when the
 * protocol has a schema, which holds them at runtime.
 *
 * @template A - Protocol type
 * @template K - Operation/method key
 * @template O - Further options of the step
 */
export type ServerHookArguments<A, K, O = NoWait> = A extends { readonly $route: infer R }
	? Partial<R> extends R
		? [options?: R & ServerHookMatcher<ExtractServerRequest<A, K>> & O]
		: [options: R & ServerHookMatcher<ExtractServerRequest<A, K>> & O]
	: [options?: ProtocolRequestOptions<A> & ServerHookMatcher<ExtractServerRequest<A, K>> & O];
