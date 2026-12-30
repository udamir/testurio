/**
 * Protocol Types
 *
 * Type definitions for protocols.
 */

import type { AsyncSchemaInput, SyncSchemaInput } from "../../validation";

// =============================================================================
// Network Configuration
// =============================================================================

/**
 * TLS/SSL configuration. Certificates and keys are PEM text, not paths:
 * `readFileSync("server.crt", "utf8")`.
 */
export interface TlsConfig {
	/** `false` switches TLS off and ignores the other options. Default: true */
	enabled?: boolean;
	/** Certificate authorities that are trusted, as PEM text */
	ca?: string;
	/** Own certificate, as PEM text. A server needs one. */
	cert?: string;
	/** Private key of `cert`, as PEM text */
	key?: string;
	/** Accept every certificate of the other side (for testing only). Default: false */
	insecureSkipVerify?: boolean;
	/** Server name for SNI (Server Name Indication) */
	serverName?: string;
}

/**
 * Network address configuration
 */
export interface Address {
	/** Hostname or IP address */
	host: string;
	/** Port number */
	port: number;
	/** Path of the connection, only for WebSocket. HTTP has its paths in the requests and routes. */
	path?: string;
	/** Optional TLS configuration */
	tls?: TlsConfig;
}

/** A target that may be known only after another server has started: its port, for example */
export type TargetAddress = Address | (() => Address | Promise<Address>);

// =============================================================================
// Schema Configuration
// =============================================================================

/**
 * Validation options for sync components (Client, Server).
 * Controls auto-validation of requests and responses.
 */
export interface SyncValidationOptions {
	/** Validate request data (outgoing for Client, incoming for Server). Default: true */
	validateRequests?: boolean;
	/** Validate response data (incoming for Client, outgoing for Server). Default: true */
	validateResponses?: boolean;
}

/**
 * Validation options for async components (AsyncClient, AsyncServer).
 * Controls auto-validation of messages and events.
 */
export interface AsyncValidationOptions {
	/** Validate client→server messages (sendMessage, onMessage). Default: true */
	validateMessages?: boolean;
	/** Validate server→client events (sendEvent, onEvent). Default: true */
	validateEvents?: boolean;
}

/**
 * Validation options for MQ components (Publisher, Subscriber).
 * Controls auto-validation of published/received messages.
 */
export interface MQValidationOptions {
	/** Validate published/received messages. Default: true */
	validateMessages?: boolean;
}

/**
 * Schema definition
 */
export interface SchemaDefinition {
	type: "openapi" | "protobuf" | "json-schema" | "custom";
	content: string | Record<string, unknown>;
	validate?: boolean;
}

// =============================================================================
// Message Types
// =============================================================================

/**
 * Generic message type for async protocols
 */
export interface Message<T = unknown> {
	/** Message type/name */
	type: string;
	/** Message payload */
	payload: T;
	/** Optional trace ID for correlation */
	traceId?: string;
}

// =============================================================================
// Timeout Configuration
// =============================================================================

/**
 * Timeout configuration for protocols
 * All timeouts are in milliseconds.
 */
export interface TimeoutConfig {
	/** Connection establishment timeout (default: 5000ms) */
	connectionTimeout?: number;
	/** Request/response timeout (default: 30000ms) */
	requestTimeout?: number;
	/** Idle connection timeout (default: 60000ms) */
	idleTimeout?: number;
}

/**
 * Default timeout values in milliseconds
 */
export const DEFAULT_TIMEOUTS: Required<TimeoutConfig> = {
	connectionTimeout: 5000,
	requestTimeout: 30000,
	idleTimeout: 60000,
};

// =============================================================================
// Protocol Handles
// =============================================================================

/** Options of a component for its connections, the same for all protocols */
export interface ConnectionOptions {
	/** Address to listen on. Port 0 takes a free port. */
	listenAddress?: Address;
	/** Address of the other side; for a server the backend of a proxy */
	targetAddress?: TargetAddress;
	/** TLS of the own server, or of the connection of a client */
	tls?: TlsConfig;
	/** TLS from a proxy to its backend */
	targetTls?: TlsConfig;
}

/**
 * Protocol-level server configuration for starting a server/proxy
 */
export type ServerProtocolConfig = {
	listenAddress: Address; // Address to listen on
	tls?: TlsConfig; // TLS configuration
	timeouts?: TimeoutConfig; // Timeout configuration
};

/**
 * Protocol-level client configuration for creating a client connection
 */
export type ClientProtocolConfig = {
	targetAddress: Address; // Target address to connect to
	tls?: TlsConfig; // TLS configuration
	timeouts?: TimeoutConfig; // Timeout configuration
	connectionId?: string; // Pre-assigned connection ID (for async protocols)
	connectParams?: unknown; // Protocol-specific connection parameters (typed at builder level)
};

/**
 * Base sync request options - common fields for all sync protocols
 * Protocols can extend this with protocol-specific options.
 */
export type SyncRequestOptions<TReq = unknown> = {
	/**
	 * Limit in ms for this request with its complete response, instead of `timeout` of the protocol. It is
	 * not sent. After it the request fails with `ERR_REQUEST_TIMEOUT`. A response step has its own limit.
	 */
	timeout?: number;
} & TReq;

/**
 * Base sync operation structure
 */
export interface SyncOperation<TReq = unknown, TRes = unknown> {
	request: TReq;
	response: TRes;
}

/**
 * Base operations type - maps operation names to operation definitions
 * Uses a mapped type that works with both index signatures and concrete interfaces
 */
export type Operations<T = object> = {
	[K in keyof T]?: T[K];
};

/**
 * Sync operations type - maps operation names to request/response pairs
 * Uses a mapped type that works with both index signatures and concrete interfaces
 */
export type SyncOperations<T = object> = Operations<T>;

/**
 * Async messages type - maps message names to message definitions
 * Uses a mapped type that works with both index signatures and concrete interfaces
 */
export type AsyncMessages<T = object> = {
	clientMessages: {
		[K in keyof T]?: Record<string, unknown>;
	};
	serverMessages: {
		[K in keyof T]?: Record<string, unknown>;
	};
};

// =============================================================================
// Base Protocol Interface
// =============================================================================

/** Whose message it is: client and server have their own ones */
export type MessageDirection = "request" | "response" | "clientMessage" | "serverMessage";

/** Fields of a message that are not in its definition */
export interface UnknownFields {
	/** Name of the definition */
	message: string;
	/** Paths of the fields */
	fields: string[];
}

/**
 * Base protocol interface - common for sync and async protocols
 *
 * @template M - Message/operation definition type
 * @template TServerAdapter - Server adapter type returned by createServer
 * @template TClientAdapter - Client adapter type returned by createClient
 */
export interface IBaseProtocol<M = unknown, TServerAdapter = unknown, TClientAdapter = unknown> {
	/** Protocol type identifier (e.g., "http", "tcp", "websocket") */
	readonly type: string;

	/** Requests with one response, or messages over a connection */
	readonly kind: "sync" | "async";

	/** Phantom type for message type inference */
	readonly $types: M;

	/** Runtime validation schema (optional) */
	readonly schema?: SyncSchemaInput | AsyncSchemaInput;

	/**
	 * For a protocol that has no use for `path` of an address: what to do instead. Such a path is refused
	 * with this text as the hint. Without it the protocol gets the path.
	 */
	readonly noPathHint?: string;

	/**
	 * Check a message of the user before it is sent, when only the protocol knows its form. It throws for
	 * one that cannot be sent as it is, and returns the fields that would be lost.
	 *
	 * @param operation - Operation or message type
	 */
	checkMessage?(operation: string, direction: MessageDirection, message: unknown): UnknownFields | undefined;

	/** Create and start a server (component owns the returned adapter) */
	createServer(config: ServerProtocolConfig): Promise<TServerAdapter>;

	/** Create a client connection (component owns the returned adapter) */
	createClient(config: ClientProtocolConfig): Promise<TClientAdapter>;
}

// =============================================================================
// Request Matching
// =============================================================================

/**
 * Message type matcher function
 * @param messageType - Operation identifier (method name, message type, etc.)
 * @param payload - Protocol-specific request data
 * @returns true if matched, false otherwise
 *
 * Uses method signature pattern to achieve bivariance, allowing
 * MessageMatcher<HttpRequest> to be assignable to MessageMatcher<unknown>.
 */
export type MessageMatcher<T = unknown> = {
	messageMatcher(messageType: string, payload: T): boolean;
}["messageMatcher"];

// =============================================================================
// Sync Protocol (HTTP, gRPC Unary)
// =============================================================================

/**
 * Sync protocol interface for request/response protocols
 *
 * @template M - Operations definition type
 * @template TReq - Request type (for phantom type)
 * @template TRes - Response type (for phantom type)
 */
export interface ISyncProtocol<M extends SyncOperations = SyncOperations, TReq = unknown, TRes = unknown>
	extends IBaseProtocol<M, ISyncServerAdapter, ISyncClientAdapter> {
	/** Phantom type for request type inference */
	readonly $request: TReq;

	/** Phantom type for response type inference */
	readonly $response: TRes;

	/**
	 * Create request matcher from options.
	 * If returns function, it will be used for matching.
	 * If returns string or not implemented, exact string matching is used.
	 *
	 * @param messageType - Operation identifier
	 * @param payload - Protocol-specific request data
	 * @returns Matcher function or string for exact match
	 */
	createMessageTypeMatcher?(messageType: string, payload: TReq): MessageMatcher<TReq> | string;

	/**
	 * A server of this protocol does not learn the names of operations: a hook whose matcher is only a
	 * name would never match, so it is refused when it is declared. Default: false
	 */
	readonly needsRoute?: boolean;

	/** Find what is wrong with a request of the user, before it is sent. The body is not looked at. */
	checkRequest?(request: unknown): InvalidPart | undefined;

	/** Find what is wrong with the answer of a mock, so that its test case fails before anything is sent */
	checkAnswer?(answer: unknown): InvalidPart | undefined;

	/** Text of an answer that the protocol regards as a failure, such as `5 NOT_FOUND`: no schema describes it */
	describeFailure?(response: unknown): string | undefined;

	/**
	 * The form in which the hooks of an operation get a request, for example with numbers in the query where its schema says
	 * number.
	 * The same object for the same request and operation. Default: the request itself
	 */
	requestForHooks?(operation: string, request: unknown): unknown;

	/** The form in which the schema of an operation describes a request. Default: the request itself */
	requestForSchema?(operation: string, request: unknown): unknown;
}

/** A part of a request or an answer that cannot be sent */
export interface InvalidPart {
	/** For example `headers.x-id`; missing when it is the whole value */
	part?: string;
	/** Continues the text "must be" */
	expected: string;
	/** Short text of what is there instead, without secrets */
	received: string;
	/** Original error, for example of the encoding */
	cause?: unknown;
}

/**
 * Fields that a protocol adds to every response, whatever its service definition says. gRPC has the
 * phantom type `$statusFields` for them: the status, metadata and trailers.
 */
export type StatusFields<A> = A extends { readonly $statusFields: infer F } ? F : unknown;

/** Whether the compiler treats A and B as one type, `{}` and `unknown` as two */
type IsSame<A, B> = (<X>() => X extends A ? 1 : 2) extends <X>() => X extends B ? 1 : 2 ? true : false;

/**
 * Whether T is unknown or any. `unknown extends T` is also true for `{}` and for a type that has only optional
 * fields, when the compiler runs without `strictNullChecks`.
 */
export type IsUnknown<T> = 0 extends 1 & T ? true : IsSame<T, unknown>;

/** A response with the fields of its protocol. One of which nothing is known stays so. */
export type WithStatus<A, TResponse> = IsUnknown<TResponse> extends true ? TResponse : TResponse & StatusFields<A>;

/** Answer of a mock that is a failure for the protocol. gRPC has the phantom type `$failedAnswer` for it. */
export type FailedAnswer<A> = A extends { readonly $failedAnswer: infer F } ? F : never;

/** What becomes of a request */
export type RequestOutcome<TRes = unknown> =
	| {
			kind: "answer";
			response: TRes;
			/** Only in a proxy: the response as the client adapter gave it, when hooks made `response` of it */
			received?: TRes;
	  }
	/** No answer at all, on purpose */
	| { kind: "drop" }
	/** No hook wanted it; the protocol sends its own answer for that */
	| { kind: "unhandled" };

/** Options of one request */
export interface RequestOptions {
	/** Limit for the response in ms */
	timeout?: number;
	/** Ends the request when it is aborted */
	signal?: AbortSignal;
	/**
	 * Only in a proxy: the request as the server adapter gave it. The data are what hooks made of it, or
	 * the same object. What they did not change is sent on as it arrived.
	 */
	received?: unknown;
}

/**
 * What a client adapter got from the other side. An adapter may also return the bare response, which
 * stands for `ok: true`.
 *
 * `ok: false` is an answer that the protocol itself regards as a failure, as gRPC does with every status
 * except OK. An `onResponse()` with a handler gets its `response`, otherwise the step fails with
 * `reason`. HTTP has no such answers: 4xx and 5xx are `ok: true`.
 */
export type RequestResult<TRes = unknown> =
	| { ok: true; response: TRes }
	| {
			ok: false;
			response: TRes;
			/** Text for the error of the step */
			reason: string;
			/** Status of the protocol */
			code?: string | number;
	  };

/** What an adapter resolved with, as a result */
export function toRequestResult<TRes>(answer: TRes | RequestResult<TRes>): RequestResult<TRes> {
	return isRequestResult(answer) ? answer : { ok: true, response: answer };
}

function isRequestResult<TRes>(answer: TRes | RequestResult<TRes>): answer is RequestResult<TRes> {
	return typeof answer === "object" && answer !== null && "response" in answer && "ok" in answer;
}

/** What a server adapter tells about a request besides its content */
export interface RequestContext {
	/** Aborted when the client leaves before it has the answer */
	signal?: AbortSignal;
	/** What the client gets when no hook wants the request, for messages: `404` */
	unhandled?: string;
}

/**
 * Server adapter for sync protocols
 * Wraps the server instance, component owns it
 */
export interface ISyncServerAdapter {
	/** Address on which the server really listens */
	readonly address: Address;

	/** Register request handler. It returns what becomes of the request. */
	onRequest<TReq = unknown, TRes = unknown>(
		handler: (messageType: string, request: TReq, context?: RequestContext) => Promise<RequestOutcome<TRes>>
	): void;

	/**
	 * Called for a proxy. What is no request goes straight to this backend, for example a WebSocket on the port of an
	 * HTTP server. It may change while the server runs.
	 */
	forwardTo?(backend: () => ISyncClientAdapter | undefined): void;

	/** Stop server */
	stop(): Promise<void>;
}

/**
 * Client adapter for sync protocols
 * Wraps the client connection, component owns it
 */
export interface ISyncClientAdapter {
	/**
	 * Send request and wait for response.
	 * An adapter whose protocol knows failed answers resolves with a `RequestResult` of the response.
	 */
	request<TReq = unknown, TRes = unknown>(messageType: string, data: TReq, options?: RequestOptions): Promise<TRes>;

	/** Close client connection */
	close(): Promise<void>;
}

// =============================================================================
// Async Protocol (WebSocket, TCP, gRPC Stream)
// =============================================================================

/**
 * Async protocol interface for bidirectional message protocols
 *
 * @template M - Messages definition type
 * @template TConnectParams - Protocol-specific connection parameters type
 * @template TContext - What the protocol tells about a connection of a server
 */
export interface IAsyncProtocol<M extends AsyncMessages = AsyncMessages, TConnectParams = unknown, TContext = unknown>
	extends IBaseProtocol<M, IAsyncServerAdapter, IAsyncClientAdapter> {
	/** Phantom type for connection parameters inference */
	readonly $connectParams?: TConnectParams;

	/** Phantom type for the context of a connection */
	readonly $context?: TContext;

	/** Find what is wrong with the reason that a server gives to `disconnect()`, when the test is declared */
	checkDisconnect?(reason: DisconnectReason): InvalidPart | undefined;
}

/**
 * Server adapter for async protocols
 * Wraps the server instance, component owns it
 */
export interface IAsyncServerAdapter {
	/** Address on which the server really listens */
	readonly address: Address;

	/** Register connection handler - called for each new client connection */
	onConnection(handler: (connection: IAsyncClientAdapter) => void): void;

	/** Stop server and close all connections */
	stop(): Promise<void>;
}

/**
 * Why a connection ended, as far as the protocol tells it.
 */
export interface DisconnectReason {
	/** Status or close code of the protocol (gRPC: the status code) */
	code?: number;
	/** Text that the peer sent with it */
	message?: string;
	/** Set when the protocol regards the ending as a failure (gRPC: every status except OK) */
	error?: Error;
}

/**
 * Client adapter for async protocols
 * Used for both:
 * - Client connections (AsyncClient -> server)
 * - Server-side connections (AsyncServer <- client)
 */
export interface IAsyncClientAdapter<TContext = unknown> {
	/** Unique connection identifier */
	readonly id: string;

	/**
	 * Protocol-specific connection context.
	 * Each protocol defines its own context type:
	 * - GrpcProtocol: { metadata: Record<string, string | string[]> }
	 * - WsProtocol: { path: string, query: Record<string, string>, headers: Record<string, string> }
	 * - TcpProtocol: { remoteAddress: string, remotePort: number }
	 */
	readonly context?: TContext;

	/** Send message to the other end */
	send(message: Message): Promise<void>;

	/** After the own close() the other end still sends messages, because close() ended only the own side */
	readonly isReceiving?: boolean;

	/**
	 * Parameters with which a proxy opens its own connection to the target for this one
	 * (gRPC: the metadata of the client). Omit it when there is nothing to pass on.
	 */
	readonly forwardParams?: unknown;

	/**
	 * Close connection. `reason` is what the other end shall see (gRPC: the status, INTERNAL
	 * for an `error` without a `code`); a protocol that cannot send one ignores it.
	 */
	close(reason?: DisconnectReason): Promise<void>;

	/** Check if connected */
	readonly isConnected: boolean;

	/** Register message handler */
	onMessage(handler: (message: Message) => void): void;

	/** Register close handler. The reason is optional: not every protocol knows one. */
	onClose(handler: (reason?: DisconnectReason) => void): void;

	/** Register error handler */
	onError(handler: (error: Error) => void): void;

	/** Register the handler for an end that sends nothing more, but still takes messages (gRPC: half close) */
	onEnd?(handler: () => void): void;
}

// =============================================================================
// Type Extraction Helpers
// =============================================================================

/**
 * Extract messages type from async adapter.
 * Checks for: messages, protocol, or service (for gRPC streaming)
 * @template A - Protocol type
 */
export type ProtocolMessages<A> = A extends { $types: infer M }
	? M
	: A extends { $types: { protocol: infer P } }
		? P
		: A extends { $types: { service: infer S } }
			? S
			: Record<string, unknown>;

/**
 * Extract service definition from sync protocol (HTTP, gRPC Unary)
 * Uses $types phantom type from BaseSyncProtocol
 * @template A - Protocol type
 */
export type ProtocolService<A> = A extends { $types: infer T } ? T : Record<string, unknown>;

/**
 * Extract request options type from protocol (HTTP, gRPC Unary)
 * @template A - Protocol type
 */
export type ProtocolRequestOptions<A> = A extends { $request: infer R }
	? R extends Record<string, unknown>
		? R
		: Record<string, unknown>
	: Record<string, unknown>;

/**
 * Extract connect params type from async protocol.
 * Falls back to Record<string, unknown> for protocols without $connectParams.
 * @template P - Protocol type
 */
export type ProtocolConnectParams<P> = P extends { $connectParams?: infer C }
	? IsUnknown<C> extends true
		? Record<string, unknown>
		: C
	: Record<string, unknown>;

/**
 * What a protocol with messages takes as its service. An interface and a type literal both fit.
 */
export interface MessageService {
	/** Messages of the client by name, with their data */
	clientMessages: object;
	/** Messages of the server by name, with their data. `{}` for a server that sends none */
	serverMessages: object;
}

/**
 * What a protocol tells about a connection: its path and headers, metadata or address. `unknown` for a protocol that
 * does not name it.
 * @template P - Protocol type
 */
export type ProtocolContext<P> = P extends { $context?: infer C } ? C : unknown;

// =============================================================================
// Loose Mode Detection (Flexible Protocol Types)
// =============================================================================

/**
 * Generic loose mode detection for sync protocols.
 * Checks if the service definition has an index signature (any string key).
 *
 * @template S - Service definition type
 * @returns true if loose mode (index signature), false if strict mode (specific keys)
 *
 * Detection logic:
 * - If `string extends keyof S`, the type has an index signature `[key: string]: T`
 * - Index signature = loose mode (any string key is valid as operation ID)
 * - Specific keys only = strict mode (only defined keys are valid)
 *
 * @example
 * ```typescript
 * // Loose mode - index signature
 * type Loose = IsSyncLooseMode<{ [key: string]: { request: any; response: any } }>; // true
 *
 * // Strict mode - specific keys
 * type Strict = IsSyncLooseMode<{ getUsers: { request: any; response: any } }>; // false
 * ```
 */
export type IsSyncLooseMode<S> = string extends keyof S ? true : false;

/**
 * Generic loose mode detection for async protocols.
 * Checks if the clientMessages has an index signature (any string key).
 *
 * @template M - Messages definition type with clientMessages/serverMessages
 * @returns true if loose mode (index signature), false if strict mode (specific keys)
 *
 * @example
 * ```typescript
 * // Loose mode
 * type Loose = IsAsyncLooseMode<{
 *   clientMessages: { [key: string]: unknown };
 *   serverMessages: { [key: string]: unknown };
 * }>; // true
 *
 * // Strict mode
 * type Strict = IsAsyncLooseMode<{
 *   clientMessages: { ping: { seq: number } };
 *   serverMessages: { pong: { seq: number } };
 * }>; // false
 * ```
 */
export type IsAsyncLooseMode<M> = M extends { clientMessages: infer C }
	? string extends keyof C
		? true
		: false
	: false;

/**
 * Extract operation ID type from sync protocol with loose mode support.
 * Returns `string` for loose mode protocols, `keyof Service & string` for strict mode.
 *
 * @template A - Protocol type
 * @returns string (loose mode) or union of operation keys (strict mode)
 *
 * @example
 * ```typescript
 * // Loose mode protocol (no type parameter)
 * type LooseId = SyncOperationId<HttpProtocol>; // string
 *
 * // Strict mode protocol (with type parameter)
 * type StrictId = SyncOperationId<HttpProtocol<MyApi>>; // "getUsers" | "createUser"
 * ```
 */
export type SyncOperationId<A> =
	IsSyncLooseMode<ProtocolService<A>> extends true ? string : keyof ProtocolService<A> & string;

/**
 * Extract client message type from async protocol with loose mode support.
 * Returns `string` for loose mode protocols, `keyof clientMessages & string` for strict mode.
 *
 * @template A - Protocol type
 * @returns string (loose mode) or union of message type keys (strict mode)
 */
export type AsyncClientMessageType<A> =
	IsAsyncLooseMode<ProtocolMessages<A>> extends true ? string : keyof ClientMessages<ProtocolMessages<A>> & string;

/**
 * Extract server message type from async protocol with loose mode support.
 * Returns `string` for loose mode protocols, `keyof serverMessages & string` for strict mode.
 *
 * @template A - Protocol type
 * @returns string (loose mode) or union of message type keys (strict mode)
 */
export type AsyncServerMessageType<A> =
	IsAsyncLooseMode<ProtocolMessages<A>> extends true ? string : keyof ServerMessages<ProtocolMessages<A>> & string;

/**
 * Extract client message payload type with loose mode fallback.
 * Returns `TLoose` for loose mode protocols, typed payload for strict mode.
 *
 * @template A - Protocol type
 * @template K - Message type key
 * @template TLoose - The type without a service
 */
export type ExtractClientPayload<A, K, TLoose = unknown> =
	IsAsyncLooseMode<ProtocolMessages<A>> extends true
		? TLoose
		: ClientMessages<ProtocolMessages<A>>[K & keyof ClientMessages<ProtocolMessages<A>>];

/**
 * Extract server message payload type with loose mode fallback.
 * Returns `TLoose` for loose mode protocols, typed payload for strict mode.
 *
 * @template A - Protocol type
 * @template K - Message type key
 * @template TLoose - The type without a service
 */
export type ExtractServerPayload<A, K, TLoose = unknown> =
	IsAsyncLooseMode<ProtocolMessages<A>> extends true
		? TLoose
		: ServerMessages<ProtocolMessages<A>>[K & keyof ServerMessages<ProtocolMessages<A>>];

/** The messages of a service as a step receives them: a schema can say more about them than about those that are sent */
type AsReceived<M> = M extends { received: infer R } ? R : M;

/** `ExtractClientPayload` for the steps that receive the message */
export type ReceivedClientPayload<A, K, TLoose = unknown> = ExtractClientPayload<
	{ $types: AsReceived<ProtocolMessages<A>> },
	K,
	TLoose
>;

/** `ExtractServerPayload` for the steps that receive the event */
export type ReceivedServerPayload<A, K, TLoose = unknown> = ExtractServerPayload<
	{ $types: AsReceived<ProtocolMessages<A>> },
	K,
	TLoose
>;

/** One side of an operation as a step receives it. `TOther` when only the message that is sent is known */
export type ReceivedSide<TOperation, TSide extends "request" | "response", TOther> = TOperation extends {
	received: { readonly [P in TSide]: infer R };
}
	? R
	: TOther;

// =============================================================================
// Async Message Format Types
// =============================================================================

/**
 * Extract client messages map from async message definition.
 * @template M - Message definition type with clientMessages/serverMessages
 */
export type ClientMessages<M> = M extends { clientMessages: infer C } ? C : Record<string, unknown>;

/**
 * Extract server messages map from async message definition.
 * @template M - Message definition type with clientMessages/serverMessages
 */
export type ServerMessages<M> = M extends { serverMessages: infer S } ? S : Record<string, unknown>;
