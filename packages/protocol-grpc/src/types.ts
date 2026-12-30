/**
 * gRPC Protocol Types
 *
 * Type definitions for gRPC protocols (unary and streaming).
 * Supports both loose mode (no type parameters) and strict mode (with type parameters).
 *
 * @example Loose Mode (any operation ID)
 * ```typescript
 * const client = new Client('api', {
 *   protocol: new GrpcUnaryProtocol({ protoPath: 'service.proto' }),
 *   targetAddress: { host: 'localhost', port: 50051 },
 * });
 *
 * // Any operation ID is valid
 * api.request('GetUser', { payload: { user_id: 42 } });
 * ```
 *
 * @example Strict Mode (typed operations)
 * ```typescript
 * interface MyGrpcService {
 *   GetUser: {
 *     request: { payload: { user_id: number } };
 *     response: { payload: { name: string; email: string } };
 *   };
 * }
 *
 * const client = new Client('api', {
 *   protocol: new GrpcUnaryProtocol<MyGrpcService>({ protoPath: 'service.proto' }),
 *   targetAddress: { host: 'localhost', port: 50051 },
 * });
 *
 * // Only defined operations are valid
 * api.request('GetUser', { payload: { user_id: 42 } });
 * ```
 */

import type * as grpc from "@grpc/grpc-js";
import type { AsyncSchemaInput, SyncRequestOptions, SyncSchemaInput } from "testurio";

// =============================================================================
// Metadata
// =============================================================================

/**
 * Metadata of a call: one value, or a list for a name with several. Names that end with `-bin` have
 * a `Buffer`, all others a text.
 */
export type GrpcMetadataObject = Record<string, grpc.MetadataValue | grpc.MetadataValue[]>;

// =============================================================================
// Protocol Options
// =============================================================================

/**
 * gRPC Unary protocol options
 */
export interface GrpcUnaryProtocolOptions<S = never> {
	/** Path to .proto file(s) */
	protoPath?: string | string[];
	/** Typed schema for validation and type inference */
	schema?: S extends SyncSchemaInput ? S : SyncSchemaInput;
	/** Service of the client calls, with or without its package. Default: the first service of the files */
	serviceName?: string;
	/** Limit for the response of a call in milliseconds. Default: none, the steps have limits of their own */
	timeout?: number;
	/** Options of the channel for @grpc/grpc-js, for clients and servers */
	channelOptions?: grpc.ChannelOptions;
}

/**
 * gRPC Stream protocol options
 */
export interface GrpcStreamProtocolOptions<S = never> {
	/** Path to .proto file(s) */
	protoPath?: string | string[];
	/** Typed schema for validation and type inference */
	schema?: S extends AsyncSchemaInput ? S : AsyncSchemaInput;
	/** Service of the client calls, with or without its package. Default: the first service of the files */
	serviceName?: string;
	/** Method that a client calls. A server serves all streams of its files. */
	methodName?: string;
	/** Limit for opening a stream in milliseconds. Default: 5000 */
	timeout?: number;
	/** Options of the channel for @grpc/grpc-js, for clients and servers */
	channelOptions?: grpc.ChannelOptions;
}

/**
 * gRPC Unary request options (used by client.request())
 */
export interface GrpcUnaryRequestOptions {
	/** Request payload */
	payload?: unknown;
	/** gRPC metadata */
	metadata?: GrpcMetadataObject;
	/** Request timeout in milliseconds */
	timeout?: number;
}

// =============================================================================
// Operation Types (for type-safe unary calls)
// =============================================================================

/**
 * gRPC operation request wrapper
 */
export interface GrpcOperationRequest {
	payload: unknown;
	metadata?: GrpcMetadata;
	/** Limit for the response in milliseconds, instead of that of the protocol */
	timeout?: number;
}

/** What a client gets besides the message */
export interface GrpcStatusFields {
	/** Status of the call: 0 is OK. Every other one has no payload. */
	code?: number;
	/** Text of the status */
	details?: string;
	/** Metadata that the server sent before its answer */
	metadata?: GrpcMetadata;
	/** Metadata that came with the status */
	trailers?: GrpcMetadata;
}

/** What a mock returns to end a call with a status other than OK */
export interface GrpcErrorAnswer {
	code: number;
	details?: string;
	metadata?: GrpcMetadata;
	trailers?: GrpcMetadata;
	payload?: undefined;
}

/**
 * gRPC operation response wrapper
 */
export interface GrpcOperationResponse {
	payload: unknown;
	metadata?: GrpcMetadata;
	/** Metadata that is sent after the payload, together with the status */
	trailers?: GrpcMetadata;
}

/** An answer of a mock, or that of a backend as a proxy sends it on */
export interface GrpcAnswer {
	payload?: unknown;
	metadata?: GrpcMetadata;
	trailers?: GrpcMetadata;
	code?: number;
	details?: string;
}

/**
 * gRPC operation definition
 */
export interface GrpcOperation {
	request: GrpcOperationRequest;
	response: GrpcOperationResponse;
}

/**
 * Map of gRPC operations (method name -> operation)
 */
export type GrpcOperations<T = Record<string, unknown>> = {
	[K in keyof T]?: GrpcOperation;
};

// =============================================================================
// gRPC Service Definitions
// =============================================================================

/**
 * gRPC Metadata type for request/response headers
 */
export type GrpcMetadata<T = GrpcMetadataObject> = {
	[K in keyof T]?: grpc.MetadataValue | grpc.MetadataValue[];
};

/**
 * gRPC Method definition for type-safe gRPC unary adapters.
 * Maps method names to request/response structures with payload and metadata.
 *
 * @example
 * ```typescript
 * interface MyService {
 *   GetUser: {
 *     request: { payload: { user_id: number }; metadata?: GrpcMetadata };
 *     response: { payload: { name: string }; metadata?: GrpcMetadata };
 *   };
 * }
 * ```
 */
export interface GrpcMethod<TReq = unknown, TRes = unknown> {
	/** Request with payload and optional metadata */
	request: { payload: TReq; metadata?: GrpcMetadata };
	/** Response with payload and optional metadata */
	response: { payload: TRes; metadata?: GrpcMetadata };
}

/**
 * gRPC Service definition - maps method names to gRPC methods
 * Use interface extension for concrete service definitions
 */
export interface GrpcServiceDefinition {
	[methodName: string]: GrpcMethod;
}

/**
 * gRPC Stream Service definition for bidirectional streaming.
 * Uses separate clientMessages and serverMessages maps.
 *
 * @example
 * ```typescript
 * interface MyStreamService extends GrpcStreamServiceDefinition {
 *   clientMessages: {
 *     ping: { request_id: string; timestamp: number };
 *     subscribe: { channel: string };
 *   };
 *   serverMessages: {
 *     pong: { request_id: string; latency: number };
 *     data: { channel: string; payload: unknown };
 *   };
 * }
 * ```
 */
export interface GrpcStreamServiceDefinition {
	/** Messages that can be sent from client to server */
	clientMessages: Record<string, unknown>;
	/** Messages that can be sent from server to client */
	serverMessages: Record<string, unknown>;
}

// =============================================================================
// gRPC Request Options
// =============================================================================

/**
 * gRPC request options
 */
export interface GrpcRequestOptions extends SyncRequestOptions {
	/** gRPC method name */
	method?: string;
	/** Request metadata */
	metadata?: GrpcMetadataObject;
}

// =============================================================================
// Flexible Type System (Loose/Strict Mode)
// =============================================================================

/**
 * Generic gRPC request payload (loose mode)
 * Allows any fields when no type parameter is provided.
 */
export interface GrpcRequestPayload {
	[key: string]: unknown;
}

/**
 * Generic gRPC response payload (loose mode)
 * Allows any fields when no type parameter is provided.
 */
export interface GrpcResponsePayload {
	[key: string]: unknown;
}

/**
 * Generic gRPC message for streaming (loose mode)
 */
export interface GrpcMessagePayload {
	[key: string]: unknown;
}

/**
 * gRPC Unary operation definition
 *
 * @template TReq - Request type
 * @template TRes - Response type
 */
export interface GrpcUnaryOperation<TReq = GrpcRequestPayload, TRes = GrpcResponsePayload> {
	readonly request: TReq;
	readonly response: TRes;
}

/**
 * gRPC Stream operation definition
 *
 * @template TReq - Request/client message type
 * @template TRes - Response/server message type
 */
export interface GrpcStreamOperation<TReq = GrpcMessagePayload, TRes = GrpcMessagePayload> {
	readonly request: TReq;
	readonly response: TRes;
}

/**
 * Default gRPC unary operations - allows any string key (loose mode)
 * When GrpcUnaryProtocol is used without type parameter, this allows
 * any operation ID with generic request/response types.
 */
export interface DefaultGrpcUnaryOperations {
	[key: string]: GrpcUnaryOperation<GrpcRequestPayload, GrpcResponsePayload>;
}

/**
 * Default gRPC stream messages - allows any string key (loose mode)
 * Matches AsyncMessages format required by BaseAsyncProtocol.
 * When GrpcStreamProtocol is used without type parameter, this allows
 * any message type with generic payload.
 */
export interface DefaultGrpcStreamMessages {
	clientMessages: {
		[key: string]: unknown;
	};
	serverMessages: {
		[key: string]: unknown;
	};
}

/**
 * Base constraint for gRPC stream messages.
 * Allows any object with clientMessages and serverMessages.
 */
export interface GrpcStreamMessagesConstraint {
	clientMessages: Record<string, unknown>;
	serverMessages: Record<string, unknown>;
}

/**
 * gRPC Unary Service definition - maps operation IDs to operations
 *
 * Uses mapped type `[K in keyof T]` which does NOT require T to have
 * an index signature - it only maps over the actual keys of T.
 *
 * @template T - Service definition type
 *   - If T has index signature: loose mode (any string key)
 *   - If T has specific keys: strict mode (only defined keys)
 *
 * @example
 * ```typescript
 * // Strict mode - specific keys only, no index signature required
 * interface MyGrpcService {
 *   GetUser: { request: { payload: { id: number } }; response: { payload: { name: string } } };
 * }
 * type Strict = GrpcUnaryOperations<MyGrpcService>; // { GetUser: GrpcUnaryOperation }
 *
 * // Loose mode - index signature allows any key
 * type Loose = GrpcUnaryOperations<DefaultGrpcUnaryOperations>; // any string key
 * ```
 */
export type GrpcUnaryOperations<T = object> = {
	[K in keyof T]: GrpcUnaryOperation<
		T[K] extends { request: infer R } ? R : GrpcRequestPayload,
		T[K] extends { response: infer S } ? S : GrpcResponsePayload
	>;
};

/** What every operation of a service needs. Interfaces and type literals fit. */
export interface GrpcServiceOperation {
	request: { payload?: unknown };
	response: { payload?: unknown; code?: number };
}

/** The names of all members of a union */
type KeyOf<T> = T extends unknown ? keyof T : never;

/** Refuses every other name than `Known`, with a text for the compiler. An index signature has no names, so it is taken. */
type NoOther<T, Known extends string> = {
	[F in Exclude<KeyOf<T> & string, Known> as string extends F ? never : F]?: `no such part, use ${Known}`;
};

/**
 * The service of a GrpcUnaryProtocol: an operation for each method, or a schema. The names of the parts are those that
 * the adapters read and write, so a misspelled one is refused.
 */
export type GrpcService<S> = {
	[K in keyof S]: S[K] extends SyncSchemaInput[string]
		? S[K]
		: S[K] extends { request: infer Q; response: infer A }
			? {
					request: GrpcServiceOperation["request"] & NoOther<Q, keyof GrpcUnaryRequestOptions>;
					response: GrpcServiceOperation["response"] & NoOther<A, keyof GrpcAnswer>;
				}
			: GrpcServiceOperation;
};

// =============================================================================
// Mode Detection Types
// =============================================================================

/**
 * Check if unary protocol is in loose mode (using default operations)
 *
 * @template S - Service definition from protocol
 * @returns true if loose mode, false if strict mode
 *
 * Detection logic:
 * - If `string extends keyof S` is true, it means S has an index signature
 * - Index signature = loose mode
 * - Specific keys only = strict mode
 */
export type IsGrpcLooseMode<S> = string extends keyof S ? true : false;

/**
 * Check if stream protocol is in loose mode (using default messages)
 *
 * @template M - Messages definition from protocol (with clientMessages/serverMessages)
 * @returns true if loose mode, false if strict mode
 *
 * Detection logic:
 * - If clientMessages has an index signature, it's loose mode
 */
export type IsGrpcStreamLooseMode<M> = M extends { clientMessages: infer C }
	? string extends keyof C
		? true
		: false
	: false;

/**
 * Get valid operation ID type based on mode
 *
 * @template S - Service definition
 * @returns string (loose mode) or keyof service (strict mode)
 */
export type GrpcOperationId<S> = IsGrpcLooseMode<S> extends true ? string : keyof S & string;

// =============================================================================
// Type Extraction Helpers
// =============================================================================

/**
 * Extract request type for an operation with loose mode fallback
 *
 * @template S - Service definition
 * @template K - Operation key
 */
export type ExtractGrpcRequestData<S, K> =
	IsGrpcLooseMode<S> extends true
		? GrpcRequestPayload
		: K extends keyof S
			? S[K] extends { request: infer R }
				? R
				: GrpcRequestPayload
			: GrpcRequestPayload;

/**
 * Extract response type for an operation with loose mode fallback
 *
 * @template S - Service definition
 * @template K - Operation key
 */
export type ExtractGrpcResponseData<S, K> =
	IsGrpcLooseMode<S> extends true
		? GrpcResponsePayload
		: K extends keyof S
			? S[K] extends { response: infer R }
				? R
				: GrpcResponsePayload
			: GrpcResponsePayload;

/**
 * Extract stream request/message type with loose mode fallback
 */
export type ExtractGrpcStreamRequest<S, K> =
	IsGrpcLooseMode<S> extends true
		? GrpcMessagePayload
		: K extends keyof S
			? S[K] extends { request: infer R }
				? R
				: GrpcMessagePayload
			: GrpcMessagePayload;

/**
 * Extract stream response/message type with loose mode fallback
 */
export type ExtractGrpcStreamResponse<S, K> =
	IsGrpcLooseMode<S> extends true
		? GrpcMessagePayload
		: K extends keyof S
			? S[K] extends { response: infer R }
				? R
				: GrpcMessagePayload
			: GrpcMessagePayload;

// =============================================================================
// gRPC Stream Connection Parameters
// =============================================================================

/**
 * What a mock server knows of a gRPC stream: passed to the matcher of
 * onConnection() and waitConnection()
 */
export interface GrpcConnectionContext {
	/** Metadata of the call; the names are in lower case */
	metadata: GrpcMetadataObject;
}

/**
 * gRPC stream connection parameters.
 * Metadata applied during stream establishment.
 */
export interface GrpcStreamConnectParams {
	/** gRPC metadata for auth and routing; a `Buffer` for names that end with `-bin` */
	metadata?: GrpcMetadataObject;
}

// =============================================================================
// Protocol Type Markers
// =============================================================================

/**
 * gRPC stream options
 */
export interface GrpcStreamOptions {
	/** Initial metadata to send with stream */
	metadata?: GrpcMetadataObject;
}

/**
 * gRPC Unary Protocol type marker
 *
 * @template S - gRPC service definition
 */
export interface GrpcUnaryProtocolTypes<S extends GrpcUnaryOperations = DefaultGrpcUnaryOperations> {
	readonly request: GrpcOperationRequest;
	readonly response: GrpcOperationResponse;
	readonly options: GrpcRequestOptions;
	readonly service: S;
	/** Marker for loose mode detection */
	readonly isLooseMode: IsGrpcLooseMode<S>;
}

/**
 * gRPC Stream Protocol type marker
 *
 * @template M - gRPC stream messages definition (with clientMessages/serverMessages)
 */
export interface GrpcStreamProtocolTypes<M = DefaultGrpcStreamMessages> {
	readonly message: GrpcMessagePayload;
	readonly options: GrpcStreamOptions;
	/** Client messages definition */
	readonly clientMessages: M extends { clientMessages: infer C } ? C : Record<string, unknown>;
	/** Server messages definition */
	readonly serverMessages: M extends { serverMessages: infer S } ? S : Record<string, unknown>;
	/** Marker for loose mode detection */
	readonly isLooseMode: IsGrpcStreamLooseMode<M>;
}
