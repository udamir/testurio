/**
 * Connections of the TCP protocol: opening, messages of every size, endings and stops.
 */

import * as net from "node:net";
import { setImmediate, setTimeout } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { TcpProtocol, type TcpProtocolOptions, writeLength } from "@testurio/protocol-tcp";
import { type Message, testCase } from "testurio";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	type AsyncService,
	type AsyncTestProtocol,
	newAddress,
	newClient,
	newServer,
	runAll,
} from "../helpers/async-pairs";
import { errorOf } from "../helpers/clean-end";
import { failureOf, HOST, listen } from "../helpers/http-peers";
import { connectPlain, openClient, openPeers, openServer, type Watched, watch } from "../helpers/tcp-protocol";

/** Largest part that Node reads from a socket at once */
const CHUNK = 64 * 1024;
const SIDES = ["client", "server"] as const;

/** A message with exactly `size` bytes on the wire, without its frame */
function messageOf(size: number): Message<string> {
	const empty = JSON.stringify({ type: "a", payload: "" }).length;
	return { type: "a", payload: "x".repeat(size - empty) };
}

const frameOf = (text: string) => Buffer.concat([writeLength(text.length, 4), Buffer.from(text)]);

/** A port whose queue of new connections is full: nobody answers a further one */
async function startFullServer(): Promise<number> {
	const code = `
		const { parentPort } = require("node:worker_threads");
		const server = require("node:net").createServer();
		server.listen({ port: 0, host: "${HOST}", backlog: 1 }, () => {
			parentPort.postMessage(server.address().port);
			// Stops the event loop, so that no connection is taken out of the queue
			setImmediate(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0));
		});`;
	const worker = new Worker(code, { eval: true });
	onTestFinished(async () => {
		await worker.terminate();
	});
	const port = await new Promise<number>((resolve) => worker.once("message", resolve));
	// Until one gets no answer
	for (let isAnswered = true; isAnswered; ) {
		const socket = connectPlain(port);
		const answered = new Promise<boolean>((resolve) => socket.once("connect", () => resolve(true)));
		isAnswered = await Promise.race([answered, setTimeout(300, false)]);
	}
	return port;
}

const tcp = (options?: TcpProtocolOptions<AsyncService>): AsyncTestProtocol => new TcpProtocol<AsyncService>(options);

describe("opening a TCP connection", () => {
	it("T-TCP-04: timeout limits the attempt", async () => {
		const port = await startFullServer();
		const openSockets = () => process.getActiveResourcesInfo().filter((name) => name.startsWith("TCP")).length;
		const before = openSockets();

		const startedAt = performance.now();
		const failure = await failureOf(openClient({ port }, { timeout: 200 }));
		const elapsed = performance.now() - startedAt;

		expect(failure).toMatchObject({ name: "TimeoutError", code: "ERR_CONNECT_TIMEOUT" });
		expect(failure.details).toMatchObject({ address: `${HOST}:${port}`, timeout: 200, phase: "connect" });
		expect(elapsed).toBeGreaterThanOrEqual(195);
		expect(elapsed).toBeLessThan(400);
		await expect.poll(openSockets).toBeLessThanOrEqual(before);
	});

	it("T-TCP-13: a refused connection names component, address and cause", async () => {
		const address = await newAddress();
		const client = newClient("cli", address, { protocol: tcp() });

		const result = await runAll(
			[client],
			testCase("connects", (test) => test.use(client).connect())
		);

		const { failure } = result.testCases[0];
		expect(failure).toMatchObject({
			code: "ERR_CONNECT",
			error: {
				details: {
					component: "cli",
					componentType: "AsyncClient",
					address: `${HOST}:${address.port}`,
					code: "ECONNREFUSED",
				},
				cause: { code: "ECONNREFUSED" },
			},
		});
		expect(errorOf(result)).toContain("connect ECONNREFUSED");
	});

	it("a port in use names the address", async () => {
		const { port } = await openServer();

		const failure = await failureOf(openServer({}, { listenAddress: { host: HOST, port } }));

		expect(failure).toMatchObject({ code: "ERR_COMPONENT_START", details: { address: `${HOST}:${port}` } });
		expect(failure.message).toContain("EADDRINUSE");
	});

	it("T-TCP-10: matchers of onConnection get the address of the client", async () => {
		const address = await newAddress();
		const server = newServer("srv", address, { protocol: tcp() });
		const client = newClient("cli", address, { protocol: tcp() });
		const contexts: unknown[] = [];

		const result = await runAll(
			[server, client],
			testCase("connects", (test) => {
				test.use(server).onConnection("local", {
					matcher: (context) => {
						contexts.push(context);
						return true;
					},
				});
				test.use(client).connect();
				test.use(server).sendEvent("local", "news", { n: 1 });
				test
					.use(client)
					.waitEvent("news")
					.timeout(2000)
					.assert(({ n }) => n === 1);
			})
		);

		expect(result.passed, errorOf(result)).toBe(true);
		expect(contexts).toEqual([{ remoteAddress: HOST, remotePort: expect.any(Number) }]);
	});

	it("T-TCP-11: no first message is lost, 200 connections", async () => {
		const server = await openServer();
		let count = 0;
		server.onConnection((connection) => {
			watch(connection);
			connection.send({ type: "first", payload: count++ }).catch(() => {});
		});

		const clients: Watched[] = [];
		for (let i = 0; i < 200; i++) {
			const client = await openClient({ port: server.port });
			// Every other one looks late
			if (i % 2) await setImmediate();
			clients.push(watch(client));
		}

		await expect.poll(() => clients.filter(({ messages }) => messages.length === 1).length).toBe(200);
		expect(clients.map(({ messages }) => messages[0].payload)).toEqual(clients.map((_, index) => index));
	});

	it("messages, errors and the end wait for the handlers of a client", async () => {
		const port = await listen(net.createServer((socket) => socket.end('{"type":"a","payload":1}\nbroken\n')));
		const client = await openClient({ port });
		await expect.poll(() => client.isConnected).toBe(false);
		await setTimeout(20);

		const watched = watch(client);

		expect(watched.messages).toEqual([{ type: "a", payload: 1 }]);
		expect(watched.errors).toMatchObject([{ code: "ERR_DECODE" }]);
		expect(watched.endings).toEqual([{}]);
	});
});

describe("messages over TCP", () => {
	describe.each(SIDES)("%s", (side) => {
		it.each([
			["delimiter", {}, Buffer.alloc(2_000_000, "x")],
			["length", { lengthFieldLength: 4 } as const, Buffer.concat([writeLength(2_000_000, 4), Buffer.alloc(1000)])],
		])("T-TCP-05: a message above maxLength ends the connection, %s framing", async (framing, options, bytes) => {
			const { watched, peer } = await openPeers(side, { ...options, maxLength: 1000 });
			const peerClosed = new Promise((resolve) => peer.once("close", resolve));

			peer.resume().write(bytes, () => {});
			const { error } = await watched.ended;

			expect(error).toMatchObject({
				code: "ERR_FRAME_TOO_LARGE",
				details: { limit: 1000, limitName: "maxLength", direction: "received" },
			});
			const size = Number((error as unknown as { details: Record<string, unknown> }).details.size);
			if (framing === "delimiter") expect(size).toBeLessThanOrEqual(1000 + CHUNK);
			else expect(size).toBe(2_000_000);
			expect(watched.connection.isConnected).toBe(false);
			await peerClosed;
			expect(watched.endings).toHaveLength(1);
		});

		it.each([
			["half a message, delimiter", {}, '{"type":', { received: 8 }],
			[
				"half a message, length",
				{ lengthFieldLength: 4 } as const,
				frameOf('{"type":"a"}').subarray(0, 9),
				{
					received: 5,
					expected: " of 12",
				},
			],
		])("T-TCP-06: %s", async (_, options, bytes, details) => {
			const { watched, peer } = await openPeers(side, options);

			peer.end(bytes);
			const { error } = await watched.ended;

			expect(error).toMatchObject({ name: "TransportError", code: "ERR_FRAME_INCOMPLETE", details });
			expect(watched.messages).toEqual([]);
		});

		it.each([
			["a whole message, delimiter", {}, '{"type":"a"}\n', 1],
			["a whole message, length", { lengthFieldLength: 4 } as const, frameOf('{"type":"a"}'), 1],
			['only "\\n"', {}, "\n", 0],
		])("T-TCP-06: %s is a clean end", async (_, options, bytes, count) => {
			const { watched, peer } = await openPeers(side, options);

			peer.end(bytes);

			expect(await watched.ended).toEqual({});
			expect(watched.messages).toHaveLength(count);
			expect(watched.errors).toEqual([]);
		});
	});

	it.each(SIDES)("T-TCP-05: a test case fails when its %s gets too much", async (side) => {
		const address = await newAddress();
		const server = newServer("srv", address, { protocol: tcp({ maxLength: side === "server" ? 1000 : 0 }) });
		const client = newClient("cli", address, { protocol: tcp({ maxLength: side === "client" ? 1000 : 0 }) });
		const large = { n: 1, text: "x".repeat(5000) };

		const result = await runAll(
			[server, client],
			testCase("sends", (test) => {
				test.use(server).onConnection("l");
				test.use(client).connect();
				if (side === "server") test.use(client).sendMessage("ping", large);
				else test.use(server).sendEvent("l", "news", large);
				if (side === "server") test.use(server).waitDisconnect("l").timeout(2000);
				else test.use(client).waitEvent("news").timeout(2000);
			})
		);

		expect(result.passed).toBe(false);
		const name = side === "server" ? 'AsyncServer "srv"' : 'AsyncClient "cli"';
		expect(errorOf(result)).toContain(`${name}: message of`);
		expect(errorOf(result)).toContain("bytes is larger than 1000 bytes (maxLength)");
	});

	it.each([
		[1, 255, true],
		[1, 256, false],
		[2, 65535, true],
		[2, 65536, false],
	] as const)("T-TCP-08: lengthFieldLength %s with %s bytes", async (lengthFieldLength, size, fits) => {
		const server = await openServer({ lengthFieldLength });
		const accepted: Watched[] = [];
		server.onConnection((connection) => accepted.push(watch(connection)));
		const client = await openClient({ port: server.port }, { lengthFieldLength });
		const [message, small] = [messageOf(size), messageOf(100)];

		if (fits) {
			await client.send(message);
		} else {
			const failure = await failureOf(client.send(message));
			expect(failure).toMatchObject({
				code: "ERR_FRAME_TOO_LARGE",
				details: { size, limit: size - 1, limitName: "lengthFieldLength", direction: "sent" },
			});
		}
		await client.send(small);

		await expect.poll(() => accepted[0]?.messages).toEqual(fits ? [message, small] : [small]);
		expect(client.isConnected).toBe(true);
	});

	it("a message above maxLength is not sent, and the connection stays usable", async () => {
		const { watched, peer } = await openPeers("client", { maxLength: 100 });
		const received: Buffer[] = [];
		peer.on("data", (chunk) => received.push(chunk));

		const failure = await failureOf(watched.connection.send(messageOf(101)));
		await watched.connection.send(messageOf(100));

		expect(failure).toMatchObject({
			code: "ERR_FRAME_TOO_LARGE",
			details: { size: 101, limitName: "maxLength", direction: "sent" },
		});
		await expect.poll(() => Buffer.concat(received).length).toBe(101);
	});

	it("messages keep their order with a codec that takes its time, and the end comes last", async () => {
		const seen: string[] = [];
		const codec = {
			name: "slow",
			wireFormat: "text" as const,
			encode: (message: unknown) => JSON.stringify(message),
			decode: async <T>(wire: string | Uint8Array): Promise<T> => {
				const message = JSON.parse(String(wire));
				await setTimeout(message.payload);
				return message;
			},
		};
		const { watched, peer } = await openPeers("client", { codec });
		watched.connection.onMessage(({ payload }) => seen.push(`message ${payload}`));
		watched.connection.onClose(() => seen.push("end"));

		peer.end([30, 1, 10].map((payload) => `${JSON.stringify({ type: "a", payload })}\n`).join(""));

		await expect.poll(() => seen).toEqual(["message 30", "message 1", "message 10", "end"]);
	});
});

describe("the end of a TCP connection", () => {
	it("T-TCP-13: a reset during a wait", async () => {
		const address = await newAddress();
		await listen(
			net.createServer((socket) => socket.once("data", () => socket.resetAndDestroy())),
			address.port
		);
		const client = newClient("cli", address, { protocol: tcp() });

		const result = await runAll(
			[client],
			testCase("waits", (test) => {
				test.use(client).connect();
				test.use(client).sendMessage("ping", { n: 1 });
				test.use(client).waitEvent("pong").timeout(5000);
			})
		);

		expect(result.testCases[0].failure).toMatchObject({
			code: "ERR_CONNECTION_CLOSED",
			error: {
				details: { component: "cli", address: `${HOST}:${address.port}`, reason: "read ECONNRESET" },
				cause: { code: "ECONNRESET" },
			},
		});
	});

	it.each(SIDES)("close() of the %s is reported once on both sides", async (side) => {
		const server = await openServer();
		const accepted: Watched[] = [];
		server.onConnection((connection) => accepted.push(watch(connection)));
		const client = watch(await openClient({ port: server.port }));
		await expect.poll(() => accepted.length).toBe(1);
		const [own, other] = side === "client" ? [client, accepted[0]] : [accepted[0], client];

		// The last message still arrives
		await own.connection.send({ type: "bye", payload: null });
		const closed = own.connection.close({ message: "done" });
		expect(own.connection.isConnected).toBe(false);
		await closed;
		await own.connection.close();
		await other.ended;

		expect(own.endings).toEqual([{ message: "done" }]);
		expect(other.endings).toEqual([{}]);
		expect(other.messages).toEqual([{ type: "bye", payload: null }]);
		expect([...own.errors, ...other.errors]).toEqual([]);
		expect(await failureOf(own.connection.send({ type: "late", payload: null }))).toMatchObject({
			code: "ERR_NOT_CONNECTED",
		});
	});

	it("T-TCP-12: a server stops although its clients do not read", async () => {
		const server = await openServer();
		const accepted: Watched[] = [];
		server.onConnection((connection) => {
			accepted.push(watch(connection));
			connection.send({ type: "large", payload: "x".repeat(5_000_000) }).catch(() => {});
		});
		const peers = Array.from({ length: 10 }, () => connectPlain(server.port).pause());
		await expect.poll(() => accepted.length).toBe(peers.length);

		const startedAt = performance.now();
		await server.stop();
		const elapsed = performance.now() - startedAt;

		expect(elapsed).toBeLessThan(200);
		expect(accepted.map(({ endings }) => endings.length)).toEqual(peers.map(() => 1));
	});

	it("T-TCP-12: 100 restarts on one port", async () => {
		let listenAddress = { host: HOST, port: 0 };
		for (let round = 0; round < 100; round++) {
			const server = await new TcpProtocol().createServer({ listenAddress });
			listenAddress = { host: HOST, port: server.address?.port ?? 0 };
			const accepted: Watched[] = [];
			server.onConnection((connection) => accepted.push(watch(connection)));
			const client = watch(await new TcpProtocol().createClient({ targetAddress: listenAddress }));
			await client.connection.send({ type: "a", payload: round });
			await expect.poll(() => accepted[0]?.messages, { interval: 1 }).toEqual([{ type: "a", payload: round }]);

			await server.stop();

			expect(await client.ended).toEqual({});
			await client.connection.close();
		}
		expect(listenAddress.port).toBeGreaterThan(0);
	});
});
