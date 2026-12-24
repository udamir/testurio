/**
 * WebSocket servers and clients that are not testurio, and adapters without a component.
 */

import { createRequire } from "node:module";
import { type AddressInfo, connect, type Socket } from "node:net";
import { WebSocketProtocol, type WsProtocolOptions } from "@testurio/protocol-ws";
import type { DisconnectReason, IAsyncClientAdapter, Message } from "testurio";
import { onTestFinished } from "vitest";
import type { WebSocketServer as WsServer, WebSocket as WsSocket } from "ws";

/** The library belongs to the package, not to the tests */
const requireOfPackage = createRequire(new URL("../../packages/protocol-ws/package.json", import.meta.url));
const { WebSocket, WebSocketServer } = requireOfPackage("ws") as typeof import("ws");

export const HOST = "127.0.0.1";

/** A server of the library ws, closed at the end of the test */
export async function startWsServer(
	onConnection: (socket: WsSocket, server: WsServer) => void,
	options: { protocol?: string } = {}
): Promise<number> {
	const server = new WebSocketServer({
		host: HOST,
		port: 0,
		...(options.protocol && { handleProtocols: () => options.protocol ?? false }),
	});
	server.on("connection", (socket) => {
		socket.on("error", () => {});
		onConnection(socket, server);
	});
	onTestFinished(() => {
		for (const socket of server.clients) socket.terminate();
		server.close();
	});
	await new Promise((resolve) => server.once("listening", resolve));
	return (server.address() as AddressInfo).port;
}

/** An open connection of the library ws */
export async function openSocket(port: number): Promise<WsSocket> {
	const socket = new WebSocket(`ws://${HOST}:${port}`);
	onTestFinished(() => socket.terminate());
	await new Promise((resolve) => socket.once("open", resolve));
	return socket;
}

/** An adapter that is connected to a port */
export function connectAdapter(port: number, options: WsProtocolOptions = {}): Promise<IAsyncClientAdapter> {
	return new WebSocketProtocol(options).createClient({ targetAddress: { host: HOST, port } });
}

/** Both ends of a connection between two adapters */
export async function newConnection(
	options: WsProtocolOptions = {}
): Promise<{ client: IAsyncClientAdapter; accepted: IAsyncClientAdapter }> {
	const server = await new WebSocketProtocol(options).createServer({ listenAddress: { host: HOST, port: 0 } });
	onTestFinished(() => server.stop());
	const arrived = new Promise<IAsyncClientAdapter>((resolve) => server.onConnection(resolve));
	const client = await connectAdapter(server.address?.port ?? 0, options);
	return { client, accepted: await arrived };
}

export type Seen = Message | Error | { end: DisconnectReason | undefined };

/** Everything that an adapter reports from now on, until the end of its connection */
export function record(adapter: IAsyncClientAdapter): { seen: Seen[]; ended: Promise<DisconnectReason> } {
	const seen: Seen[] = [];
	const ended = new Promise<DisconnectReason>((resolve) => {
		adapter.onMessage((message) => seen.push(message));
		adapter.onError((error) => seen.push(error));
		adapter.onClose((end) => {
			seen.push({ end });
			resolve(end ?? {});
		});
	});
	return { seen, ended };
}

/** A client that makes the handshake and then never answers, not even a close frame */
export async function connectSilentClient(port: number): Promise<Socket> {
	const socket = connect({ host: HOST, port });
	onTestFinished(() => {
		socket.destroy();
	});
	socket.on("error", () => {});
	socket.write(
		`GET / HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
			`Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.alloc(16).toString("base64")}\r\n\r\n`
	);
	await new Promise((resolve) => socket.once("data", resolve));
	return socket;
}
