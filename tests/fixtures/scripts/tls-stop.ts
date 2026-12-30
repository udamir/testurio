/**
 * Stops servers with TLS that have open connections. Closed in the wrong order, these break the next TLS
 * connection of the process or let Node crash.
 */

import { subscribe } from "node:diagnostics_channel";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { connect, Server, type TLSSocket } from "node:tls";
import { TcpProtocol } from "@testurio/protocol-tcp";
import { WebSocketProtocol } from "@testurio/protocol-ws";
import { HttpProtocol } from "testurio";

const PROTOCOLS = {
	HTTP: () => new HttpProtocol(),
	WebSocket: () => new WebSocketProtocol(),
	TCP: () => new TcpProtocol(),
};

const [name, client, certFile, keyFile] = process.argv.slice(2);
const [cert, key] = [certFile, keyFile].map((file) => readFileSync(file, "utf-8"));
const newProtocol = PROTOCOLS[name as keyof typeof PROTOCOLS];

let listening: unknown;
subscribe("tracing:net.server.listen:asyncStart", (message) => {
	listening = Reflect.get(Object(message), "server");
});

for (let i = 0; i < 30; i++) {
	const listenAddress = { host: "127.0.0.1", port: 0 };
	const server = await newProtocol().createServer({ listenAddress, tls: { cert, key } });
	if (!(listening instanceof Server)) throw new Error("the TLS server was not seen");
	const tlsServer = listening;
	const stopped = new Promise<void>((resolve, reject) => {
		// At once, or many turns of the event loop later
		tlsServer.on("secureConnection", () => {
			if (client === "gone") socket.destroy();
			if (i % 2) void server.stop().then(resolve, reject);
			else setTimeout(() => void server.stop().then(resolve, reject), 5);
		});
		tlsServer.on("tlsClientError", reject);
	});

	const socket: TLSSocket = connect({ ...listenAddress, port: server.address.port, ca: cert, servername: "localhost" });
	socket.on("error", () => {});
	const closed = once(socket, "close");
	await stopped;
	await closed;
}
console.log("done");
process.exit();
