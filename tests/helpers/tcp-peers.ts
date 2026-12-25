/**
 * Servers that make trouble on the connection of a driver.
 */

import { type AddressInfo, connect, createServer, type Socket } from "node:net";

export interface TcpPeer {
	port: number;
	/** Connections that no side has closed yet */
	readonly open: number;
	/** From now on nothing is answered or sent on, and connections stay open */
	freeze(): void;
	close(): Promise<void>;
}

async function listen(onClient: (client: Socket, isFrozen: () => boolean) => void): Promise<TcpPeer> {
	const clients = new Set<Socket>();
	const open = new Set<Socket>();
	let frozen = false;
	const server = createServer({ allowHalfOpen: true }, (client) => {
		clients.add(client);
		open.add(client);
		client.on("error", () => {});
		client.once("end", () => open.delete(client));
		client.once("close", () => {
			open.delete(client);
			clients.delete(client);
		});
		onClient(client, () => frozen);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	return {
		port: (server.address() as AddressInfo).port,
		get open() {
			return open.size;
		},
		freeze: () => {
			frozen = true;
		},
		close: async () => {
			for (const client of clients) client.destroy();
			await new Promise((resolve) => server.close(resolve));
		},
	};
}

/** Accepts every connection and says nothing */
export function startSilentServer(): Promise<TcpPeer> {
	return listen((client) => {
		client.on("end", () => client.end());
		client.resume();
	});
}

/** Sends everything on to a server, until it is frozen */
export function startForwarder(target: { host: string; port: number }): Promise<TcpPeer> {
	return listen((client, isFrozen) => {
		const server = connect(target);
		server.on("error", () => client.destroy());
		client.on("data", (data) => isFrozen() || server.write(data));
		server.on("data", (data) => isFrozen() || client.write(data));
		// A frozen network does not tell the other side that one side has ended
		client.on("end", () => isFrozen() || server.end());
		server.on("end", () => isFrozen() || client.end());
		client.once("close", () => server.destroy());
	});
}
