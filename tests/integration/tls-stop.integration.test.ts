/**
 * Servers with TLS that stop while a client is connected.
 */

import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { Socket } from "node:net";
import path from "node:path";
import { connect, Server, TLSSocket } from "node:tls";
import { TcpProtocol } from "@testurio/protocol-tcp";
import { WebSocketProtocol } from "@testurio/protocol-ws";
import { HttpProtocol } from "testurio";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { runScript } from "../helpers/run-script";

const TLS_DIR = path.resolve(import.meta.dirname, "../fixtures/tls");
const FILES = ["cert.pem", "key.pem"].map((file) => path.join(TLS_DIR, file));

describe.each(["HTTP", "WebSocket", "TCP"])("the stop of a %s server with TLS", (protocol) => {
	// In a process of its own, because Node may crash
	it.each(["connected", "gone"])("does not harm the next connection, client %s", async (client) => {
		const { stdout } = await runScript("tls-stop", [protocol, client, ...FILES]);
		expect(stdout).toBe("done\n");
	});
});

// Node 26 itself closes the encrypted socket of a server for HTTP first, so there this cannot fail for HTTP and
// WebSocket. tests/unit/server-sockets.test.ts checks the order without that help.
it.each([
	["HTTP", () => new HttpProtocol()],
	["WebSocket", () => new WebSocketProtocol()],
	["TCP", () => new TcpProtocol()],
])("the stop of a %s server with TLS destroys the encrypted socket before the raw one", async (_, newProtocol) => {
	const [cert, key] = FILES.map((file) => readFileSync(file, "utf-8"));
	let listening: unknown;
	const onListen = (message: unknown) => {
		listening = Reflect.get(Object(message), "server");
	};
	subscribe("tracing:net.server.listen:asyncStart", onListen);
	onTestFinished(() => void unsubscribe("tracing:net.server.listen:asyncStart", onListen));
	const listenAddress = { host: "127.0.0.1", port: 0 };
	const server = await newProtocol().createServer({ listenAddress, tls: { cert, key } });
	if (!(listening instanceof Server)) throw new Error("the TLS server was not seen");

	const ofServer = new Set<unknown>();
	listening.on("connection", (socket) => ofServer.add(socket));
	listening.on("secureConnection", (socket) => ofServer.add(socket));
	const secured = once(listening, "secureConnection");
	const client = connect({ ...listenAddress, port: server.address.port, ca: cert, servername: "localhost" });
	client.on("error", () => {});
	await secured;

	const destroy = vi.spyOn(Socket.prototype, "destroy");
	onTestFinished(() => destroy.mockRestore());
	await server.stop();
	client.destroy();

	const destroyed = destroy.mock.contexts.filter((socket) => ofServer.has(socket));
	const order = [...new Set(destroyed)].map((socket) => (socket instanceof TLSSocket ? "encrypted" : "raw"));
	expect(order).toEqual(["encrypted", "raw"]);
});
