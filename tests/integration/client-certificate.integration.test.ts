/**
 * Servers with an authority: they ask a client for its certificate, but do not need one.
 */

import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { once } from "node:events";
import { connect, Server } from "node:tls";
import { TcpProtocol } from "@testurio/protocol-tcp";
import { WebSocketProtocol } from "@testurio/protocol-ws";
import { HttpProtocol } from "testurio";
import { describe, expect, it, onTestFinished } from "vitest";
import { CERT, HOST, KEY } from "../helpers/http-peers";

const LISTEN = "tracing:net.server.listen:asyncStart";
const OWN = { cert: CERT, key: KEY };

describe("a server with tls.ca", () => {
	it.each([
		["HTTP", () => new HttpProtocol()],
		["WebSocket", () => new WebSocketProtocol()],
		["TCP", () => new TcpProtocol()],
	])("%s asks for a certificate and takes a client without one", async (_, createProtocol) => {
		/** The name in the certificate that the server got */
		const nameSeen = async (serverTls: { ca?: string }, clientTls: object) => {
			let found: Server | undefined;
			const note = (message: unknown) => {
				const server: unknown = Reflect.get(Object(message), "server");
				if (server instanceof Server) found = server;
			};
			subscribe(LISTEN, note);
			const listenAddress = { host: HOST, port: 0 };
			const server = await createProtocol().createServer({ listenAddress, tls: { ...OWN, ...serverTls } });
			unsubscribe(LISTEN, note);
			onTestFinished(() => server.stop());
			if (!found) throw new Error("the TLS server was not seen");

			const accepted = once(found, "secureConnection");
			const client = connect({
				host: HOST,
				port: server.address.port,
				ca: CERT,
				servername: "localhost",
				...clientTls,
			});
			client.on("error", () => {});
			const [socket] = await accepted;
			const name = socket.getPeerCertificate().subject?.CN;
			client.destroy();
			return name;
		};
		expect(await nameSeen({ ca: CERT }, OWN)).toBe("localhost");
		expect(await nameSeen({ ca: CERT }, {})).toBeUndefined();
		expect(await nameSeen({}, OWN)).toBeUndefined();
	});
});
