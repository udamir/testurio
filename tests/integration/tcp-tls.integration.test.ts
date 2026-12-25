/**
 * TLS of the TCP protocol: whom a client trusts, and when it reports a connection.
 */

import * as net from "node:net";
import * as tls from "node:tls";
import type { TcpConnectionContext } from "@testurio/protocol-tcp";
import type { TlsConfig } from "testurio";
import { testCase } from "testurio";
import { describe, expect, it } from "vitest";
import { newAddress, newClient, newProtocol, newServer, runAll } from "../helpers/async-pairs";
import { errorOf } from "../helpers/clean-end";
import { CERT, failureOf, HOST, KEY, listen } from "../helpers/http-peers";
import { startSilentServer } from "../helpers/tcp-peers";
import { openClient, openServer, watch } from "../helpers/tcp-protocol";

/** The certificate is made for this name */
const NAME = "localhost";
const SERVER_TLS: TlsConfig = { cert: CERT, key: KEY };

async function startTlsServer(config: TlsConfig = {}) {
	const server = await openServer({}, { listenAddress: { host: NAME, port: 0 }, tls: { ...SERVER_TLS, ...config } });
	const contexts: unknown[] = [];
	server.onConnection((connection) => {
		contexts.push(connection.context);
		watch(connection);
		connection.send({ type: "hello", payload: null }).catch(() => {});
	});
	return { port: server.port, contexts };
}

describe("TLS of the TCP protocol", () => {
	it("T-TCP-01: a certificate that is not trusted is refused", async () => {
		const { port, contexts } = await startTlsServer();

		const failure = await failureOf(openClient({ host: NAME, port, tls: {} }));

		expect(failure).toMatchObject({ name: "TransportError", code: "ERR_TLS_VERIFY" });
		expect(failure.details).toMatchObject({ address: `${NAME}:${port}`, code: "DEPTH_ZERO_SELF_SIGNED_CERT" });
		expect(failure.cause).toBeInstanceOf(Error);
		expect(failure.message).toContain("tls.ca");
		expect(failure.message).toContain("tls.insecureSkipVerify");
		expect(contexts).toEqual([]);
	});

	it("T-TCP-01: the protocol option tls checks the certificate as well", async () => {
		const { port } = await startTlsServer();

		const failure = await failureOf(openClient({ host: NAME, port }, { tls: true }));

		expect(failure.code).toBe("ERR_TLS_VERIFY");
	});

	it.each([
		["tls.ca", { tls: { ca: CERT } }, {}],
		["tls.insecureSkipVerify", { tls: { insecureSkipVerify: true } }, {}],
		["the protocol option insecureSkipVerify", {}, { tls: true, insecureSkipVerify: true }],
	])("T-TCP-01: %s makes the connection", async (_, config, options) => {
		const { port } = await startTlsServer();

		const watched = watch(await openClient({ host: NAME, port, ...config }, options));

		await expect.poll(() => watched.messages).toEqual([{ type: "hello", payload: null }]);
		expect(watched.errors).toEqual([]);
	});

	it("T-TCP-01: the error of a test names the client", async () => {
		const address = { ...(await newAddress()), host: NAME };
		const server = newServer("srv", address, { protocol: newProtocol("TCP"), tls: SERVER_TLS });
		const client = newClient("cli", address, { protocol: newProtocol("TCP"), tls: {} });

		const result = await runAll(
			[server, client],
			testCase("connects", (test) => test.use(client).connect())
		);

		expect(result.testCases[0].failure).toMatchObject({ code: "ERR_TLS_VERIFY" });
		expect(errorOf(result)).toContain('AsyncClient "cli" does not trust the certificate of localhost:');
	});

	it("T-TCP-02: a server that answers without TLS", async () => {
		const port = await listen(
			net.createServer((socket) => {
				socket.write("220 welcome, this is plain text\r\n");
			})
		);

		const failure = await failureOf(openClient({ port, tls: { ca: CERT } }));

		expect(failure.code).toBe("ERR_TLS_VERIFY");
		expect(failure.message).toContain("peer speaks no TLS");
	});

	it("T-TCP-02: a server that never answers the handshake", async () => {
		const silent = await startSilentServer();
		try {
			const startedAt = performance.now();
			const failure = await failureOf(openClient({ port: silent.port, tls: { ca: CERT } }, { timeout: 150 }));

			expect(failure).toMatchObject({ name: "TimeoutError", code: "ERR_CONNECT_TIMEOUT" });
			expect(failure.details).toMatchObject({ address: `${HOST}:${silent.port}`, timeout: 150, phase: "tls" });
			expect(performance.now() - startedAt).toBeLessThan(1000);
			await expect.poll(() => silent.open).toBe(0);
		} finally {
			await silent.close();
		}
	});

	it("T-TCP-02: a TCP server of testurio without TLS never counts as connected", async () => {
		const server = await openServer();
		server.onConnection(watch);

		const failure = await failureOf(
			openClient({ port: server.port, tls: { insecureSkipVerify: true } }, { timeout: 150 })
		);

		expect(["ERR_TLS_VERIFY", "ERR_CONNECT_TIMEOUT"]).toContain(failure.code);
	});

	it("T-TCP-03: a certificate for another name", async () => {
		const port = await listen(tls.createServer({ cert: CERT, key: KEY }));

		const failure = await failureOf(openClient({ port, tls: { ca: CERT } }));
		const client = await openClient({ port, tls: { ca: CERT, serverName: NAME } });

		expect(failure).toMatchObject({ code: "ERR_TLS_VERIFY", details: { code: "ERR_TLS_CERT_ALTNAME_INVALID" } });
		expect(failure.message).toContain(`it is for ${NAME}, not for ${HOST}`);
		expect(client.isConnected).toBe(true);
	});

	it("T-TCP-03: the certificate of a client is in the context of its connection", async () => {
		const { port, contexts } = await startTlsServer({ ca: CERT });

		const known = watch(await openClient({ host: NAME, port, tls: { ca: CERT, cert: CERT, key: KEY } }));
		const unknown = watch(await openClient({ host: NAME, port, tls: { ca: CERT } }));
		await expect.poll(() => known.messages.length + unknown.messages.length).toBe(2);

		const [first, second] = contexts as TcpConnectionContext[];
		expect(first.certificate?.subject).toMatchObject({ CN: NAME });
		expect(second).toEqual({ remoteAddress: expect.any(String), remotePort: expect.any(Number) });
	});

	it("a server stops although a client has not finished the handshake", async () => {
		const server = await openServer({}, { tls: SERVER_TLS });
		const socket = net.connect({ host: HOST, port: server.port });
		socket.on("error", () => {});
		await new Promise((resolve) => socket.once("connect", resolve));

		const startedAt = performance.now();
		await server.stop();

		expect(performance.now() - startedAt).toBeLessThan(1000);
	});
});
