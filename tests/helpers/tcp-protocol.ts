/**
 * Both sides of a TCP connection for tests of the protocol itself: adapters, and plain sockets as the other side.
 */

import * as net from "node:net";
import { TcpProtocol, type TcpProtocolOptions } from "@testurio/protocol-tcp";
import type {
	ClientProtocolConfig,
	DisconnectReason,
	IAsyncClientAdapter,
	IAsyncServerAdapter,
	Message,
	ServerProtocolConfig,
} from "testurio";
import { createDeferred } from "testurio/internal";
import { onTestFinished } from "vitest";
import { HOST, listen } from "./http-peers";

/** What an adapter reported since its handlers were set */
export interface Watched {
	connection: IAsyncClientAdapter;
	messages: Message[];
	errors: Error[];
	endings: DisconnectReason[];
	/** Resolved with the first ending */
	ended: Promise<DisconnectReason>;
}

export function watch(connection: IAsyncClientAdapter): Watched {
	const ended = createDeferred<DisconnectReason>();
	const watched: Watched = { connection, messages: [], errors: [], endings: [], ended: ended.promise };
	connection.onMessage((message) => watched.messages.push(message));
	connection.onError((error) => watched.errors.push(error));
	connection.onClose((reason = {}) => {
		watched.endings.push(reason);
		ended.resolve(reason);
	});
	return watched;
}

/** A client that is closed at the end of the test */
export async function openClient(
	config: Omit<ClientProtocolConfig, "targetAddress"> & { host?: string; port: number },
	options: TcpProtocolOptions = {}
): Promise<IAsyncClientAdapter> {
	const { host = HOST, port, ...rest } = config;
	const client = await new TcpProtocol(options).createClient({ ...rest, targetAddress: { host, port } });
	onTestFinished(() => client.close());
	return client;
}

export type TestServer = IAsyncServerAdapter & { port: number };

export async function openServer(
	options: TcpProtocolOptions = {},
	config: Partial<ServerProtocolConfig> = {}
): Promise<TestServer> {
	const listenAddress = { host: HOST, port: 0 };
	const server = await new TcpProtocol(options).createServer({ listenAddress, ...config });
	onTestFinished(() => server.stop());
	return Object.assign(server, { port: server.address?.port ?? 0 });
}

/** An adapter whose other side is a plain socket, as a client and as a connection of a server */
export async function openPeers(
	side: "client" | "server",
	options: TcpProtocolOptions = {}
): Promise<{ watched: Watched; peer: net.Socket }> {
	const peer = createDeferred<net.Socket>();
	const watched = createDeferred<Watched>();
	if (side === "client") {
		const port = await listen(net.createServer(peer.resolve));
		watched.resolve(watch(await openClient({ port }, options)));
	} else {
		const server = await openServer(options);
		server.onConnection((connection) => watched.resolve(watch(connection)));
		peer.resolve(connectPlain(server.port));
	}
	return { watched: await watched.promise, peer: await peer.promise };
}

/** A plain socket that is destroyed at the end of the test */
export function connectPlain(port: number): net.Socket {
	const socket = net.connect({ host: HOST, port });
	socket.on("error", () => {});
	onTestFinished(() => {
		socket.destroy();
	});
	return socket;
}
