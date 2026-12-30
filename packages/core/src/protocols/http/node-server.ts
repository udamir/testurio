/**
 * HTTP server on node:http and node:https.
 */

import * as http from "node:http";
import * as https from "node:https";
import type { AddressInfo, Socket } from "node:net";
import { type Duplex, pipeline } from "node:stream";
import { finished } from "node:stream/promises";
import { setTimeout as wait } from "node:timers/promises";
import type { TlsConfig } from "../base";
import { ServerSockets, serverTls } from "../tls";
import { endToEnd } from "./headers";
import type { HeaderList, UpgradeHandler, WireHandler, WireServer } from "./wire.types";

/** Many parallel test cases connect at once */
const BACKLOG = 4096;
/** Time in ms that clients have to close idle connections when the server stops */
const CLOSE_TIME = 40;

export interface NodeServerOptions {
	host: string;
	port: number;
	tls?: TlsConfig;
}

/** Since 24.9 a server can say which upgrades it wants. An older one would get all of them instead of its requests. */
export function canFilterUpgrades(version = process.versions.node): boolean {
	const [major, minor] = version.split(".").map(Number);
	return major > 24 || (major === 24 && minor >= 9);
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

function writeHead(socket: Duplex, status: number, reason: string | undefined, headers: HeaderList): void {
	const lines = headers.map(([name, value]) => `${name}: ${value}`);
	const start = `HTTP/1.1 ${status} ${reason ?? http.STATUS_CODES[status] ?? ""}`;
	socket.write([start, ...lines, "", ""].join("\r\n"), "latin1");
}

/** Joins a client with a backend that speaks WebSocket. What they say is not looked at. */
async function join(upgrade: UpgradeHandler, req: http.IncomingMessage, socket: Duplex): Promise<void> {
	const { method = "GET", url: target = "/", rawHeaders } = req;
	const abort = new AbortController();
	const onClose = () => abort.abort(new Error("the client closed the connection"));
	// Node has taken its own listener away
	socket.on("error", () => {});
	socket.on("close", onClose);
	try {
		const result = await upgrade({ method, target, headers: pairs(rawHeaders) }, abort.signal);
		if (!result) {
			socket.destroy();
			return;
		}
		const { response, connection } = result;
		const { status, reason, headers, body } = response;
		if (connection) {
			writeHead(socket, status, reason, headers);
			connection.on("error", () => {});
			// Also after a break, of which pipe() says nothing
			connection.on("close", () => socket.destroy());
			socket.on("close", () => connection.destroy());
			socket.pipe(connection).pipe(socket);
			return;
		}
		writeHead(socket, status, reason, [...endToEnd(headers), ["Connection", "close"]]);
		socket.end(body);
	} catch {
		// The backend has not answered with anything that can be sent
		socket.destroy();
	} finally {
		socket.off("close", onClose);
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
	// Anything else stays a request: some clients ask for HTTP/2 with every one
	const shouldUpgradeCallback = ({ headers }: http.IncomingMessage) =>
		headers.upgrade?.toLowerCase() === "websocket" && server.listenerCount("upgrade") > 0;
	const server: http.Server = tls
		? https.createServer({ ...serverTls(tls), shouldUpgradeCallback }, listener)
		: http.createServer({ shouldUpgradeCallback }, listener);
	const onUpgrade = (upgrade: UpgradeHandler) => {
		if (!canFilterUpgrades()) return;
		server.on("upgrade", (req, socket, head) => {
			idle.delete(req.socket);
			if (head.length > 0) socket.unshift(head);
			void join(upgrade, req, socket);
		});
	};

	const sockets = new ServerSockets(server);
	// Requests over TLS arrive on a socket of their own
	server.on(tls ? "secureConnection" : "connection", (socket: Socket) => {
		socket.on("close", () => idle.delete(socket));
	});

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
			sockets.destroy();
		});
	};

	return new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen({ host, port, backlog: BACKLOG }, () => {
			server.off("error", reject);
			// A server that listens on a port has an address object
			const { address, port: boundPort } = server.address() as AddressInfo;
			resolve({ host: address, port: boundPort, onUpgrade, close });
		});
	});
}
