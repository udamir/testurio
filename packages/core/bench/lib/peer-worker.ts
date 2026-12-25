/** Answers HTTP requests, or sends WebSocket messages back. Its port goes to the parent process. */

import { WebSocketProtocol } from "@testurio/protocol-ws";
import { HttpProtocol, type HttpRequest } from "testurio";
import { bodyOf, type PeerArgs } from "./peer.ts";
import { ANY_PORT, cpuSince, workerArgs } from "./worker.ts";

const { protocol, size = 1000 } = workerArgs<PeerArgs>();

async function startHttp(): Promise<number> {
	const server = await new HttpProtocol().createServer({ listenAddress: ANY_PORT });
	const body = bodyOf(size);
	server.onRequest(async (_, request: HttpRequest) => ({
		kind: "answer",
		response: { code: 200, body: request.body ?? body },
	}));
	return server.address.port;
}

async function startWebSocket(): Promise<number> {
	const server = await new WebSocketProtocol().createServer({ listenAddress: ANY_PORT });
	server.onConnection((connection) => {
		connection.onMessage((message) => connection.send(message));
		connection.onClose(() => {});
		connection.onError(console.error);
	});
	return server.address.port;
}

const port = await (protocol === "http" ? startHttp() : startWebSocket());
const start = process.cpuUsage();
process.on("message", () => process.send?.(cpuSince(start)));
process.on("disconnect", () => process.exit());
process.send?.(port);
