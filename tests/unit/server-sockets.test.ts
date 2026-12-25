/**
 * The order in which the sockets of a server are destroyed.
 */

import { once } from "node:events";
import { readFileSync } from "node:fs";
import { connect as connectRaw, Socket } from "node:net";
import path from "node:path";
import { connect, createServer, TLSSocket } from "node:tls";
import { ServerSockets } from "testurio/internal";
import { expect, it, onTestFinished, vi } from "vitest";

const TLS_DIR = path.resolve(import.meta.dirname, "../fixtures/tls");
const read = (file: string) => readFileSync(path.join(TLS_DIR, file), "utf-8");

async function startServer() {
	const cert = read("cert.pem");
	const server = createServer({ cert, key: read("key.pem") });
	server.on("tlsClientError", () => {});
	const sockets = new ServerSockets(server);
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	onTestFinished(() => void server.close());
	const listening = server.address();
	if (listening === null || typeof listening === "string") throw new Error("the server has no port");
	const { port } = listening;
	return { server, sockets, address: { host: "127.0.0.1", port }, cert };
}

it("destroys the encrypted socket of a connection before the raw one", async () => {
	const { server, sockets, address, cert } = await startServer();
	const secured = once(server, "secureConnection");
	const client = connect({ ...address, ca: cert, servername: "localhost" });
	client.on("error", () => {});
	await secured;

	const destroy = vi.spyOn(Socket.prototype, "destroy");
	onTestFinished(() => destroy.mockRestore());
	sockets.destroy();

	const order = [...new Set(destroy.mock.contexts)].map((socket) =>
		socket instanceof TLSSocket ? "encrypted" : "raw"
	);
	expect(order).toEqual(["encrypted", "raw"]);
	if (!client.closed) await once(client, "close");
});

it("destroys a connection whose handshake is not done", async () => {
	const { server, sockets, address } = await startServer();
	const connected = once(server, "connection");
	const client = connectRaw(address);
	client.on("error", () => {});
	await connected;

	sockets.destroy();

	if (!client.closed) await once(client, "close");
	expect(client.destroyed).toBe(true);
});
