/**
 * WebSocket Protocol Types
 *
 * Type definitions for WebSocket protocol.
 */

import type { IncomingHttpHeaders } from "node:http";
import type { AsyncSchemaInput, Codec, Message } from "testurio";

// =============================================================================
// WebSocket Service Definition
// =============================================================================

/**
 * WebSocket Service definition for bidirectional messaging.
 * Uses separate clientMessages and serverMessages maps.
 *
 * @example
 * ```typescript
 * interface MyWsService extends WsServiceDefinition {
 *   clientMessages: {
 *     ping: { seq: number };
 *     subscribe: { channel: string };
 *   };
 *   serverMessages: {
 *     pong: { seq: number };
 *     subscribed: { channel: string; success: boolean };
 *   };
 * }
 * ```
 */
export interface WsServiceDefinition {
	/** Messages that can be sent from client to server */
	clientMessages: Record<string, unknown>;
	/** Messages that can be sent from server to client */
	serverMessages: Record<string, unknown>;
}

// =============================================================================
// WebSocket Protocol Options
// =============================================================================

/**
 * WebSocket protocol options
 */
export interface WsProtocolOptions<S = never> {
	/** Limit in ms for opening a connection, 0 for none. Default: 5000 */
	timeout?: number;
	/**
	 * Subprotocols. A client offers them unless connect() names others. A server accepts the first one of
	 * the client that is in this list; without a list it accepts the first one of the client.
	 */
	protocols?: string | string[];
	/** Limit in bytes for a message that arrives, 0 for none. A larger one ends the connection. Default: 100 MB */
	maxLength?: number;
	/**
	 * Message codec for encoding/decoding.
	 * Defaults to JsonCodec if not specified.
	 *
	 * @example MessagePack codec
	 * ```typescript
	 * const protocol = new WebSocketProtocol({
	 *   codec: new MessagePackCodec(),
	 * });
	 * ```
	 */
	codec?: Codec<string | Uint8Array>;
	/** Typed schema for validation and type inference */
	schema?: S extends AsyncSchemaInput ? S : AsyncSchemaInput;
}

// =============================================================================
// WebSocket Connection Parameters
// =============================================================================

/**
 * WebSocket connection parameters.
 * HTTP-level params applied during the WebSocket handshake.
 */
export interface WsConnectParams {
	/** HTTP headers for WebSocket handshake (e.g., Authorization) */
	headers?: Record<string, string>;
	/** URL query parameters appended to connection URL */
	query?: Record<string, string>;
	/** URL path override (overrides targetAddress.path) */
	path?: string;
	/** WebSocket subprotocols */
	protocols?: string[];
}

/**
 * What a server knows about a connection. The matchers of onConnection() and waitConnection() get it.
 */
export interface WsConnectionContext {
	/** Path of the URL, without the query */
	path: string;
	/** Query of the URL. Of a repeated name the last value counts. */
	query: Record<string, string>;
	/** Headers of the handshake, their names in lower case */
	headers: IncomingHttpHeaders;
	/** Subprotocol of the connection, "" for none */
	protocol: string;
	remoteAddress?: string;
}

// =============================================================================
// Internal Types
// =============================================================================

/**
 * Pending message resolver for waitForMessage
 */
export interface PendingMessage {
	resolve: (message: Message) => void;
	reject: (error: Error) => void;
	messageType: string | string[];
	matcher?: string | ((payload: unknown) => boolean);
	timeout: NodeJS.Timeout;
}
