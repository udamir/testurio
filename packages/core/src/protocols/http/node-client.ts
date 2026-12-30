/**
 * HTTP client on node:http and node:https with its own limited pool of connections.
 */

import * as http from "node:http";
import * as https from "node:https";
import type { Socket } from "node:net";
import { pipeline } from "node:stream";
import { setImmediate as nextTurn } from "node:timers/promises";
import { addressText } from "./address";
import { getHeader } from "./headers";
import { pairs } from "./node-server";
import type { UpgradeAnswer, WireClient, WireRequest, WireResponse } from "./wire.types";

/** Methods that may be repeated, RFC 9110 9.2.2 */
const REPEATABLE = new Set(["GET", "HEAD", "PUT", "DELETE", "OPTIONS", "TRACE"]);
/** Methods for which "no body" is the normal case; all others say so with a length of 0 */
const USUALLY_EMPTY = new Set(["GET", "HEAD", "DELETE", "OPTIONS", "TRACE", "CONNECT"]);
/**
 * No server closes a connection for being idle within this time in ms. When a connection breaks that
 * was used more recently, the server refused the request itself, and a second one would be wrong.
 */
const MIN_IDLE_TIME = 1000;
/** After a longer pause in ms, news about the idle connections may wait to be read */
const FRESH_TIME = 1;

export interface NodeClientOptions {
	host: string;
	port: number;
	tls?: { ca?: string; cert?: string; key?: string; servername?: string; rejectUnauthorized: boolean };
	maxConnections: number;
}

interface LastUse {
	at: number;
	bytesWritten: number;
}

function hostHeader({ host, port, tls }: NodeClientOptions): string {
	const isDefault = port === (tls ? 443 : 80);
	return isDefault ? addressText({ host }) : addressText({ host, port });
}

export function createNodeClient(options: NodeClientOptions): WireClient {
	const { host, port, tls, maxConnections } = options;
	const poolOptions = { keepAlive: true, maxSockets: maxConnections, maxFreeSockets: maxConnections };
	const agent = tls ? new https.Agent({ ...poolOptions, ...tls }) : new http.Agent(poolOptions);
	const start = tls ? https.request : http.request;
	const defaultHost = hostHeader(options);
	const lastUses = new WeakMap<Socket, LastUse>();
	let lastFree = 0;
	agent.on("free", (socket: Socket) => {
		lastFree = performance.now();
		lastUses.set(socket, { at: lastFree, bytesWritten: socket.bytesWritten });
	});

	const headersOf = ({ method, headers, body }: WireRequest): string[] => {
		const flat = headers.flat();
		if (getHeader(headers, "host") === undefined) flat.unshift("Host", defaultHost);
		if (getHeader(headers, "content-length") !== undefined) return flat;
		if (body instanceof Uint8Array) flat.push("Content-Length", String(body.length));
		else if (body) flat.push("Transfer-Encoding", "chunked");
		else if (!USUALLY_EMPTY.has(method)) flat.push("Content-Length", "0");
		return flat;
	};

	/** The server closed the connection while it was idle, and the request can be sent again */
	const isStale = (req: http.ClientRequest, { method, body }: WireRequest, error: NodeJS.ErrnoException): boolean => {
		const lastUse = req.reusedSocket && req.socket && lastUses.get(req.socket);
		if (!lastUse || !req.socket || (error.code !== "ECONNRESET" && error.code !== "EPIPE")) return false;
		if (body !== undefined && !(body instanceof Uint8Array)) return false;
		if (req.socket.bytesWritten === lastUse.bytesWritten) return true;
		return REPEATABLE.has(method) && performance.now() - lastUse.at >= MIN_IDLE_TIME;
	};

	const closeIdle = () => {
		for (const sockets of Object.values(agent.freeSockets)) {
			for (const socket of sockets ?? []) socket.destroy();
		}
	};

	const attempt = (request: WireRequest, signal: AbortSignal, canRepeat: boolean): Promise<WireResponse> =>
		new Promise((resolve, reject) => {
			const { method, target, body } = request;
			const req = start({ host, port, method, path: target, headers: headersOf(request), agent });
			const abort = () => req.destroy(signal.reason);
			signal.addEventListener("abort", abort, { once: true });
			req.on("close", () => signal.removeEventListener("abort", abort));
			req.on("response", (res) => {
				const { statusCode: status = 0, statusMessage: reason, rawHeaders } = res;
				resolve({ status, reason, headers: pairs(rawHeaders), body: res });
			});
			req.on("error", (error) => {
				if (canRepeat && !signal.aborted && isStale(req, request, error)) {
					// The others are as old: the second attempt needs a new connection
					closeIdle();
					attempt(request, signal, false).then(resolve, reject);
				} else reject(error);
			});
			if (body === undefined || body instanceof Uint8Array) req.end(body);
			else pipeline(body, req, () => {});
		});

	const upgrade = (request: WireRequest, signal: AbortSignal): Promise<UpgradeAnswer> =>
		new Promise((resolve, reject) => {
			const { method, target: path } = request;
			const req = start({ host, port, method, path, headers: headersOf(request), agent: false, ...tls, signal });
			const responseOf = ({ statusCode: status = 0, statusMessage: reason, rawHeaders }: http.IncomingMessage) => ({
				status,
				reason,
				headers: pairs(rawHeaders),
			});
			req.on("upgrade", (res, connection, head) => {
				// Its first bytes may come together with the answer
				if (head.length > 0) connection.unshift(head);
				resolve({ response: responseOf(res), connection });
			});
			req.on("response", (res) => resolve({ response: { ...responseOf(res), body: res } }));
			req.on("error", (error) => reject(signal.aborted ? signal.reason : error));
			req.end();
		});

	return {
		upgrade,
		async send(request, signal) {
			if (Object.keys(agent.freeSockets).length > 0 && performance.now() - lastFree > FRESH_TIME) {
				// Two turns of the event loop read what has arrived: a connection that the server has closed
				// leaves the pool before it gets a request
				await nextTurn();
				await nextTurn();
			}
			signal.throwIfAborted();
			return attempt(request, signal, true);
		},
		close: () => agent.destroy(),
	};
}
