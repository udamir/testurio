/**
 * The seam between the HTTP adapters and the code that moves bytes: messages as they are on the
 * connection. It knows nothing about routes, JSON or errors of testurio. Internal.
 */

import type { Readable } from "node:stream";

/** In their order and case. A repeated header is repeated. */
export type HeaderList = ReadonlyArray<readonly [name: string, value: string]>;

/** Complete, or as it arrives */
export type WireBody = Uint8Array | Readable;

export interface WireRequest {
	method: string;
	/** Path and query, not decoded */
	target: string;
	headers: HeaderList;
	body?: WireBody;
}

export interface WireResponse {
	status: number;
	reason?: string;
	headers: HeaderList;
	body?: WireBody;
}

/** Messages whose body has arrived completely */
export type FullRequest = WireRequest & { body?: Uint8Array };
export type FullResponse = WireResponse & { body?: Uint8Array };

/** The bytes of a body of the user, or a promise when they have to be read first */
export type BodyBytes = Uint8Array | Promise<Uint8Array>;
/** Messages of the user, ready to be sent when their bytes are there */
export type EncodedRequest = Omit<WireRequest, "body"> & { body?: BodyBytes };
export type EncodedResponse = Omit<WireResponse, "body"> & { body?: BodyBytes };

/**
 * Answers a request. null closes the connection without an answer.
 * The signal is aborted when the other side leaves before it has the whole answer.
 */
export type WireHandler = (request: WireRequest, signal: AbortSignal) => Promise<WireResponse | null>;

export interface WireServer {
	/** The address on which it really listens */
	readonly host: string;
	readonly port: number;
	/** Closes all connections, also those with a request in flight */
	close(): Promise<void>;
}

export interface WireClient {
	/** Resolves when the headers have arrived. The signal ends the exchange, also while the body is read. */
	send(request: WireRequest, signal: AbortSignal): Promise<WireResponse>;
	/** Closes all connections */
	close(): void;
}
