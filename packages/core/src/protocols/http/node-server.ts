/**
 * HTTP server on node:http and node:https.
 */

import * as http from "node:http";
import * as https from "node:https";
import type { AddressInfo, Socket } from "node:net";
import { pipeline } from "node:stream";
import { finished } from "node:stream/promises";
import { setTimeout as wait } from "node:timers/promises";
import type { TlsConfig } from "../base";
import { serverTls } from "../tls";
import type { HeaderList, WireHandler, WireServer } from "./wire.types";

/** Many parallel test cases connect at once */
const BACKLOG = 4096;
/** Time in ms that clients have to close idle connections when the server stops */
const CLOSE_TIME = 40;

export interface NodeServerOptions {
	host: string;
	port: number;
	tls?: TlsConfig;
}

/** Node gives names and values as one flat list */
export function pairs(raw: readonly string[]): HeaderList {
	const list: Array<[string, string]> = [];
	for (let i = 0; i < raw.length; i += 2) list.push([raw[i], raw[i + 1]]);
	return list;
}

function hasBody({ headers }: http.IncomingMessage): boolean {
	return headers["content-length"] !== undefined || headers["transfer-encoding"] !== undefined;
}

async function answer(handler: WireHandler, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
	const { method = "GET", url: target = "/", socket } = req;
	const abort = new AbortController();
	res.on("close", () => {
		if (!res.writableFinished) abort.abort(new Error("the client closed the connection"));
	});
	try {
		const headers = pairs(req.rawHeaders);
		const response = await handler({ method, target, headers, body: hasBody(req) ? req : undefined }, abort.signal);
		if (!response) {
			socket.destroy();
			return;
		}
		const { status, reason, body } = response;
		res.writeHead(status, reason, response.headers.flat());
		if (body === undefined || body instanceof Uint8Array) {
			res.end(body);
			return;
		}
		res.flushHeaders();
		// A broken source must not look like a complete answer
		pipeline(body, res, (error) => error && socket.destroy());
	} catch {
		// An answer that cannot be written, for example with status 1000
		if (res.headersSent) socket.destroy();
		else res.writeHead(500).end();
	}
}

export function startNodeServer(options: NodeServerOptions, handler: WireHandler): Promise<WireServer> {
	const { host, port, tls } = options;
	/** Connections that a client keeps for its next request */
	const idle = new Set<Socket>();
	const listener: http.RequestListener = (req, res) => {
		const { socket } = req;
		idle.delete(socket);
		res.on("close", () => !socket.destroyed && idle.add(socket));
		void answer(handler, req, res);
	};
	const server = tls ? https.createServer(serverTls(tls), listener) : http.createServer(listener);

	// server.closeAllConnections() does not know connections that are still in the TLS handshake
	const sockets = new Set<Socket>();
	const track = (socket: Socket) => {
		sockets.add(socket);
		socket.on("close", () => {
			sockets.delete(socket);
			idle.delete(socket);
		});
	};
	server.on("connection", track);
	// Requests over TLS arrive on a socket of their own
	server.on("secureConnection", track);

	/**
	 * A client learns with a delay that a connection is closed. A request sent in between fails, even when a
	 * new server listens on the port, so an idle connection counts as closed when the client has closed it too.
	 */
	const closeIdle = async () => {
		if (idle.size === 0) return;
		const timer = new AbortController();
		const closed = Array.from(idle, (socket) => finished(socket.end()).catch(() => {}));
		await Promise.race([Promise.all(closed), wait(CLOSE_TIME, undefined, { signal: timer.signal }).catch(() => {})]);
		timer.abort();
	};

	const close = async () => {
		await closeIdle();
		await new Promise<void>((resolve) => {
			server.close(() => resolve());
			for (const socket of sockets) socket.destroy();
		});
	};

	return new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen({ host, port, backlog: BACKLOG }, () => {
			server.off("error", reject);
			// A server that listens on a port has an address object
			const { address, port: boundPort } = server.address() as AddressInfo;
			resolve({ host: address, port: boundPort, close });
		});
	});
}
