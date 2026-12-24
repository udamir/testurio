/**
 * The HTTP request that opens a WebSocket connection: what a server learns from it, what a proxy sends on,
 * and why it fails.
 */

import type { IncomingHttpHeaders, IncomingMessage, OutgoingHttpHeaders } from "node:http";
import { isIPv6 } from "node:net";
import type { Address } from "testurio";
import { createError } from "testurio/internal";
import type { WsConnectionContext, WsConnectParams } from "./types";

/** Headers of one connection: they are not sent on, RFC 9110 7.6.1. The new connection has its own Host. */
const OWN_HEADERS =
	/^(?:connection|proxy-.*|keep-alive|te|trailer|transfer-encoding|upgrade|host|expect|sec-websocket-.*)$/;

/** Codes of Node for a certificate that is not trusted */
const NOT_TRUSTED = /SELF_SIGNED|UNABLE_TO_|^CERT_|ALTNAME_INVALID|HOSTNAME_MISMATCH/;
/** OpenSSL reads the plain text of a server as a broken TLS record */
const NO_TLS = /wrong version number|packet length too long/;

/** Request of a client that a proxy repeats at its backend */
export class ForwardedHandshake {
	constructor(
		readonly path: string,
		/** As it arrived, with its question mark */
		readonly query: string,
		readonly headers: OutgoingHttpHeaders,
		/** All that the client offered. The first is the one that it got. */
		readonly protocols: string[]
	) {}
}

export interface ConnectRequest {
	url: string;
	headers?: OutgoingHttpHeaders;
	protocols: string[];
}

function splitTarget({ url = "/" }: IncomingMessage): [path: string, query: string] {
	const start = url.indexOf("?");
	return start < 0 ? [url, ""] : [url.slice(0, start), url.slice(start)];
}

/** @param protocol - The subprotocol that the client got, "" for none */
export function contextOf(request: IncomingMessage, protocol: string): WsConnectionContext {
	const [path, query] = splitTarget(request);
	return {
		path,
		query: Object.fromEntries(new URLSearchParams(query)),
		headers: request.headers,
		protocol,
		remoteAddress: request.socket.remoteAddress,
	};
}

/** @param protocol - The subprotocol that the client got, "" for none */
export function forwardedHandshake(request: IncomingMessage, protocol: string): ForwardedHandshake {
	const [path, query] = splitTarget(request);
	const offered = request.headers["sec-websocket-protocol"]?.split(",").map((name) => name.trim()) ?? [];
	const others = offered.filter((name) => name !== protocol);
	return new ForwardedHandshake(path, query, endToEnd(request.headers), protocol ? [protocol, ...others] : []);
}

function endToEnd(headers: IncomingHttpHeaders): IncomingHttpHeaders {
	const named = new Set(headers.connection?.split(",").map((name) => name.trim().toLowerCase()));
	return Object.fromEntries(Object.entries(headers).filter(([name]) => !OWN_HEADERS.test(name) && !named.has(name)));
}

export function addressText({ host, port }: Address): string {
	return `${isIPv6(host) ? `[${host}]` : host}:${port}`;
}

/**
 * @param params - Parameters of connect(), or what the client of a proxy has sent
 * @param protocols - Subprotocols when the parameters have none
 */
export function connectRequest(
	address: Address,
	params: WsConnectParams | ForwardedHandshake = {},
	{ isSecure, protocols }: { isSecure: boolean; protocols: string[] }
): ConnectRequest {
	const base = `${isSecure ? "wss" : "ws"}://${addressText(address)}`;
	const urlOf = (path = "") => `${base}${path === "" || path.startsWith("/") ? "" : "/"}${path}`;
	if (params instanceof ForwardedHandshake) {
		// A path that the test gave to the target comes first
		const url = `${urlOf(address.path ?? params.path)}${params.query}`;
		return { url, headers: params.headers, protocols: params.protocols };
	}
	const query = params.query ? `?${new URLSearchParams(params.query)}` : "";
	return {
		url: `${urlOf(params.path ?? address.path)}${query}`,
		headers: params.headers,
		protocols: params.protocols ?? protocols,
	};
}

/** A certificate that is not trusted gets its own error. For others the component knows the address. */
export function connectError(error: Error, address: string): Error {
	const code = "code" in error && typeof error.code === "string" ? error.code : "";
	const isPlain = code === "EPROTO" && NO_TLS.test(error.message);
	if (!isPlain && !NOT_TRUSTED.test(code)) return error;
	const reason = `${isPlain ? "it does not speak TLS" : error.message} (${code})`;
	return createError("ERR_TLS_VERIFY", { address, reason, code }, { cause: error });
}

export function refusedHandshake({ statusCode, statusMessage }: IncomingMessage, address: string): Error {
	const status = [statusCode, statusMessage].filter(Boolean).join(" ");
	const reason = `the server answered the handshake with ${status}`;
	return createError("ERR_CONNECT", { address, reason, code: statusCode });
}
