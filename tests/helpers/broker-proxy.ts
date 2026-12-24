/**
 * Stands between an adapter and its broker, to make the broker go away.
 */

import { type AddressInfo, connect, createServer, type Server, type Socket } from "node:net";

export interface BrokerProxy {
	port: number;
	/** A connection to this port makes the trouble, and ends when it is made */
	troublePort: number;
	/** Connections that were made until now */
	readonly attempts: number;
	close(): Promise<void>;
}

/** cut: all connections break and new ones are refused; freeze: nothing is sent on any more */
export type Trouble = "cut" | "freeze";

async function listen(onConnection: (socket: Socket) => void): Promise<Server> {
	const server = createServer(onConnection);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	return server;
}

const portOf = (server: Server) => (server.address() as AddressInfo).port;

/** @param target - The broker; without one every connection is accepted and gets no answer */
export async function startBrokerProxy(
	target: { host: string; port: number } | undefined,
	trouble: Trouble = "cut"
): Promise<BrokerProxy> {
	const sockets = new Set<Socket>();
	const track = (socket: Socket) => {
		sockets.add(socket);
		socket.on("error", () => {});
		socket.once("close", () => sockets.delete(socket));
	};
	let attempts = 0;
	let isFrozen = false;
	const proxy = await listen((client) => {
		attempts++;
		track(client);
		if (!target) {
			client.resume();
			return;
		}
		const broker = connect(target);
		track(broker);
		client.on("data", (data) => isFrozen || broker.write(data));
		broker.on("data", (data) => isFrozen || client.write(data));
		client.once("close", () => broker.destroy());
		broker.once("close", () => client.destroy());
	});
	const cut = () => {
		proxy.close();
		for (const socket of sockets) socket.destroy();
	};
	const control = await listen((socket) => {
		socket.on("error", () => {});
		if (trouble === "freeze") isFrozen = true;
		else cut();
		socket.end();
	});
	return {
		port: portOf(proxy),
		troublePort: portOf(control),
		get attempts() {
			return attempts;
		},
		close: async () => {
			cut();
			control.close();
		},
	};
}
