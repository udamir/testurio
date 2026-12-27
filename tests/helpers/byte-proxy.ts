/**
 * Stands between a client and its server, and decides how the bytes of the server arrive.
 */

import { type AddressInfo, connect, createServer, type Socket } from "node:net";
import { setImmediate as nextTurn } from "node:timers/promises";
import { createServer as createTlsServer, type TlsOptions } from "node:tls";

export interface ByteProxyOptions {
	/** Bytes that arrive together, at most. Without it as the server sends them. */
	pieceSize?: number;
	/** Clients have to use TLS */
	tls?: TlsOptions;
}

export interface ByteProxy {
	port: number;
	/** Ends the connections as soon as this text has arrived, wherever that is in a message */
	cutBehind(text: string): void;
	close(): Promise<void>;
}

export async function startByteProxy(
	target: { host: string; port: number },
	{ pieceSize = Number.POSITIVE_INFINITY, tls }: ByteProxyOptions = {}
): Promise<ByteProxy> {
	const sockets = new Set<Socket>();
	let end: string | undefined;

	async function* pieces(source: Socket) {
		for await (const chunk of source as AsyncIterable<Buffer>) {
			for (let at = 0; at < chunk.length; at += pieceSize) {
				yield chunk.subarray(at, at + pieceSize);
				await nextTurn();
			}
		}
	}

	const join = async (client: Socket) => {
		const server = connect(target);
		let isCut = false;
		for (const [socket, other] of [
			[client, server],
			[server, client],
		]) {
			sockets.add(socket);
			socket.on("error", () => {});
			socket.once("close", () => {
				sockets.delete(socket);
				// The client ends by itself. A reset would be another error.
				if (!isCut) other.destroy();
			});
		}
		client.pipe(server);
		let passed = "";
		for await (const piece of pieces(server)) {
			passed += piece.toString("latin1");
			const found = end === undefined ? -1 : passed.indexOf(end);
			if (end === undefined || found < 0) {
				client.write(piece);
				passed = passed.slice(-1000);
				continue;
			}
			client.end(piece.subarray(0, piece.length - (passed.length - found - end.length)));
			end = undefined;
			isCut = true;
			client.unpipe(server).resume();
			server.destroy();
			return;
		}
	};
	const accept = (client: Socket) => void join(client).catch(() => client.destroy());
	const proxy = tls ? createTlsServer(tls, accept) : createServer(accept);
	await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
	return {
		port: (proxy.address() as AddressInfo).port,
		cutBehind(text) {
			end = text;
		},
		close: async () => {
			proxy.close();
			for (const socket of sockets) socket.destroy();
		},
	};
}
