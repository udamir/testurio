/**
 * WebSocket connections of AsyncClient and AsyncServer: handshake, endings, limits.
 */

import * as http from "node:http";
import { WebSocketProtocol, type WsConnectionContext, type WsProtocolOptions } from "@testurio/protocol-ws";
import {
	type Address,
	AsyncClient,
	type AsyncClientOptions,
	AsyncServer,
	type AsyncServerOptions,
	type Codec,
	type DisconnectReason,
	type Message,
	type TestResult,
	testCase,
} from "testurio";
import { describe, expect, it } from "vitest";
import { type AsyncService, runAll } from "../helpers/async-pairs";
import { errorOf, expectCleanEnd } from "../helpers/clean-end";
import { CERT, KEY, listen } from "../helpers/http-peers";
import { act, runCase, warningsOf } from "../helpers/run-case";
import { connectAdapter, connectSilentClient, HOST, record, startWsServer } from "../helpers/ws-peers";

type Ws = WebSocketProtocol<AsyncService>;
type ServerOptions = Partial<AsyncServerOptions<Ws>> & { ws?: WsProtocolOptions<AsyncService> };
type ClientOptions = Partial<AsyncClientOptions<Ws>> & { ws?: WsProtocolOptions<AsyncService> };

const anyMessage = { matcher: () => true };

/** A server on a free port */
function newServer(name = "srv", { ws, ...options }: ServerOptions = {}): AsyncServer<Ws> {
	const listenAddress = { host: HOST, port: 0 };
	return new AsyncServer(name, { protocol: new WebSocketProtocol<AsyncService>(ws), listenAddress, ...options });
}

/** Known when the server has started */
function addressOf(server: AsyncServer<Ws>): () => Address {
	return () => {
		if (!server.address) throw new Error(`${server.name} has no address`);
		return server.address;
	};
}

function newClient(server: AsyncServer<Ws> | Address, { ws, ...options }: ClientOptions = {}): AsyncClient<Ws> {
	const targetAddress = server instanceof AsyncServer ? addressOf(server) : server;
	return new AsyncClient("cli", { protocol: new WebSocketProtocol<AsyncService>(ws), targetAddress, ...options });
}

/** backend, proxy and client */
function newChain(options: ServerOptions = {}) {
	const backend = newServer("backend");
	const proxy = newServer("proxy", { targetAddress: () => addressOf(backend)(), ...options });
	return { backend, proxy, client: newClient(proxy) };
}

const matching = (check: (context: WsConnectionContext) => boolean) => ({
	matcher: (context: unknown) => check(context as WsConnectionContext),
});

const expectPassed = (result: TestResult) => expect(result.passed, errorOf(result)).toBe(true);

describe("address", () => {
	it("is the bound port when the server listens on port 0", async () => {
		const server = newServer();
		const client = newClient(server);
		let address: Address | undefined;
		expect(server.address).toBeUndefined();

		const result = await runCase([server, client], (test) => {
			act(test, () => {
				address = server.address;
			});
			test.use(client).connect();
			test.use(client).sendMessage("ping", { n: 1 });
			test.use(server).waitMessage("ping", anyMessage).timeout(1000);
		});

		expect(result.error).toBeUndefined();
		expect(address).toEqual({ host: HOST, port: expect.any(Number) });
		expect(address?.port).toBeGreaterThan(0);
	});

	it("a port in use is named when the server starts", async () => {
		const port = await listen(http.createServer());
		const server = newServer("srv", { listenAddress: { host: HOST, port } });
		const result = await runCase([server], (test) => {
			test.use(server).onMessage("ping");
		});
		expect(result.failure).toMatchObject({
			code: "ERR_COMPONENT_START",
			error: { details: { address: `${HOST}:${port}`, component: "srv" } },
		});
		expect(result.error).toContain("EADDRINUSE");
	});
});

describe("TLS", () => {
	const tls = { cert: CERT, key: KEY };
	const secure = () => newServer("srv", { tls, listenAddress: { host: "localhost", port: 0 } });

	it.each([
		["its authority", { ca: CERT }],
		["insecureSkipVerify", { insecureSkipVerify: true }],
	])("T-WS-01: messages go both ways with %s", async (_, clientTls) => {
		const server = secure();
		const client = newClient(server, { tls: clientTls });
		const result = await runAll(
			[server, client],
			testCase("talks", (test) => {
				test
					.use(server)
					.onMessage("ping")
					.mockEvent("pong", ({ n }) => ({ n: n + 1 }));
				test.use(client).connect();
				test.use(client).sendMessage("ping", { n: 1 });
				test
					.use(client)
					.waitEvent("pong", anyMessage)
					.timeout(1000)
					.assert(({ n }) => n === 2);
			})
		);
		expectPassed(result);
	});

	it("T-WS-01: a certificate without its authority is refused", async () => {
		const server = secure();
		const client = newClient(server, { tls: {} });
		const result = await runCase([server, client], (test) => test.use(client).connect());
		expect(result.failure).toMatchObject({ code: "ERR_TLS_VERIFY", component: "cli" });
		expect(result.error).toContain('AsyncClient "cli" does not trust the certificate of localhost:');
	});

	it("T-WS-01: a server without TLS is told apart", async () => {
		const server = newServer();
		const client = newClient(server, { tls: { ca: CERT } });
		const result = await runCase([server, client], (test) => test.use(client).connect());
		expect(result.failure?.code).toBe("ERR_TLS_VERIFY");
		expect(result.error).toContain("it does not speak TLS");
	});
});

describe("messages", () => {
	it("T-WS-02: events that the server sends at once arrive in order at every client", async () => {
		const count = 200;
		const port = await startWsServer((socket) => {
			for (const n of [1, 2, 3]) socket.send(JSON.stringify({ type: "news", payload: { n } }));
			setTimeout(() => socket.send(JSON.stringify({ type: "news", payload: { n: 4 } })), 5);
		});
		const clients = await Promise.all(
			Array.from({ length: count }, async () => {
				const adapter = await connectAdapter(port);
				// A component may need a moment until it sets its handlers
				await new Promise((resolve) => setImmediate(resolve));
				const got: number[] = [];
				await new Promise<void>((resolve) => {
					adapter.onMessage((message) => {
						got.push((message as Message<{ n: number }>).payload.n);
						if (got.length === 4) resolve();
					});
				});
				await adapter.close();
				return got;
			})
		);
		expect(clients).toEqual(Array.from({ length: count }, () => [1, 2, 3, 4]));
	});

	it("T-WS-02: a component gets the events that come with the handshake", async () => {
		const port = await startWsServer((socket) => {
			for (const n of [1, 2, 3]) socket.send(JSON.stringify({ type: "news", payload: { n } }));
		});
		const client = newClient({ host: HOST, port });
		const got: number[] = [];
		const connects = Array.from({ length: 20 }, (_, i) =>
			testCase(`connects ${i}`, (test) => {
				const api = test.use(client);
				api.onEvent("news").assert(({ n }) => got.push(n));
				api.connect();
				api
					.waitEvent("news", { matcher: ({ n }) => n === 3 })
					.timeout(1000)
					.assert(({ n }) => n === 3);
			})
		);
		const result = await runAll([client], ...connects);
		expectPassed(result);
		expect(got).toEqual(connects.flatMap(() => [1, 2, 3]));
	});

	it("T-WS-12: a binary codec, an empty text, 10 MB and a burst arrive unchanged and in order", async () => {
		const bytes: Codec<Uint8Array> = {
			name: "bytes",
			wireFormat: "binary",
			encode: (message) => Buffer.from(JSON.stringify(message)),
			decode: (wire) => JSON.parse(new TextDecoder().decode(wire as Uint8Array)),
		};
		const server = await new WebSocketProtocol({ codec: bytes }).createServer({
			listenAddress: { host: HOST, port: 0 },
		});
		server.onConnection((connection) => connection.onMessage((message) => connection.send(message)));
		const client = await connectAdapter(server.address?.port ?? 0, { codec: bytes });
		const { seen, ended } = record(client);

		const large = "é€😀".repeat(Math.ceil(10_000_000 / 9));
		const sent: Message[] = [
			{ type: "text", payload: "" },
			{ type: "text", payload: large },
			...Array.from({ length: 2000 }, (_, n) => ({ type: "burst", payload: { n } })),
		];
		for (const message of sent) client.send(message);
		await expect.poll(() => seen.length, { timeout: 10_000 }).toBe(sent.length);
		expect(seen[1]).toEqual(sent[1]);
		expect(seen.toSpliced(1, 1)).toEqual(sent.toSpliced(1, 1));
		await client.close();
		await ended;
		await server.stop();
	});

	it("T-WS-12: a frame without content is reported and the next message arrives", async () => {
		const port = await startWsServer((socket) => {
			socket.send("");
			socket.send(JSON.stringify({ type: "news", payload: { n: 1 } }));
		});
		const client = newClient({ host: HOST, port });
		const result = await runCase([client], (test) => {
			test.use(client).connect();
			test.use(client).waitEvent("news", anyMessage).timeout(1000);
		});
		expect(result.failure?.code).toBe("ERR_DECODE");
		expect(result.steps.every(({ status }) => status === "passed")).toBe(true);
	});
});

describe("context of a connection", () => {
	const params = { path: "/chat", query: { room: "7" }, headers: { Authorization: "Bearer good" }, protocols: ["v2"] };

	it.each<[string, (context: WsConnectionContext) => boolean]>([
		["path", ({ path }) => path === "/chat"],
		["query", ({ query }) => query.room === "7"],
		["headers", ({ headers }) => headers.authorization === "Bearer good"],
		["protocol", ({ protocol }) => protocol === "v2"],
		["remoteAddress", ({ remoteAddress }) => remoteAddress === HOST],
	])("T-WS-04: a matcher can use %s", async (_, check) => {
		const server = newServer();
		const client = newClient(server);
		const result = await runCase([server, client], (test) => {
			test.use(server).onConnection("l", matching(check));
			test.use(client).connect(params);
			test.use(server).sendEvent("l", "news", { n: 1 });
			test.use(client).waitEvent("news", anyMessage).timeout(1000);
		});
		expect(result.error).toBeUndefined();
	});

	it("T-WS-04: a wrong token does not match and is mentioned", async () => {
		const server = newServer();
		const client = newClient(server);
		const result = await runCase([server, client], (test) => {
			const hasToken = matching(({ headers }) => headers.authorization === "Bearer good");
			test.use(server).onConnection("l", hasToken);
			test.use(client).connect({ headers: { Authorization: "Bearer s3cret-wrong" } });
			test.use(client).sendMessage("ping", { n: 1 });
			test.use(server).waitMessage("ping", anyMessage).timeout(1000);
		});
		expect(warningsOf(result)).toContain("WARN_UNEXPECTED_MESSAGE");
		expect(JSON.stringify(result)).not.toContain("s3cret-wrong");
	});
});

describe("proxy", () => {
	it("T-WS-05: the backend sees the handshake of the client", async () => {
		const seen: http.IncomingMessage[] = [];
		const port = await startWsServer((_, server) => server.on("connection", (_socket, request) => seen.push(request)));
		// The listener above is there for the second connection
		await (await connectAdapter(port)).close();

		const proxy = newServer("proxy", { targetAddress: { host: HOST, port } });
		const client = newClient(proxy);
		const result = await runCase([proxy, client], (test) => {
			test.use(client).connect({
				path: "/chat/a%20b",
				query: { room: "7", q: "ü&=" },
				headers: { "X-Trace": "t1", Cookie: "a=b", "X-Hop": "no", Connection: "X-Hop" },
				protocols: ["v2", "v1"],
			});
			act(test, () => expect.poll(() => seen.length).toBeGreaterThan(0));
		});

		expect(result.error).toBeUndefined();
		const { url, headers } = seen[0];
		expect(url).toBe("/chat/a%20b?room=7&q=%C3%BC%26%3D");
		expect(headers).toMatchObject({ "x-trace": "t1", cookie: "a=b", "sec-websocket-protocol": "v2,v1" });
		expect(headers.host).toBe(`${HOST}:${port}`);
		expect(headers["sec-websocket-key"]).toMatch(/^[\w+/]{22}==$/);
	});

	it("T-WS-05: Sec-WebSocket-* and Host belong to the new connection", async () => {
		const requests: http.IncomingMessage[] = [];
		const echo = http.createServer();
		echo.on("upgrade", (request, socket) => {
			requests.push(request);
			socket.destroy();
		});
		const port = await listen(echo);
		const proxy = newServer("proxy", { targetAddress: { host: HOST, port } });
		const client = newClient(proxy);
		const forwarded = await runCase([proxy, client], (test) => {
			test.use(client).connect({ headers: { Host: "public.example", "Proxy-Authorization": "x", "X-Id": "1" } });
			act(test, () => expect.poll(() => requests.length).toBe(1));
		});
		expect(forwarded.failure?.code).toBe("ERR_UPSTREAM");
		const [{ headers }] = requests;
		expect(headers).toMatchObject({ host: `${HOST}:${port}`, "x-id": "1", connection: "Upgrade" });
		expect(headers).not.toHaveProperty("proxy-authorization");
		expect(headers["sec-websocket-version"]).toBe("13");
	});

	it("T-WS-05: a path of the target comes before the one of the client", async () => {
		const backend = newServer("backend");
		const proxy = newServer("proxy", { targetAddress: () => ({ ...addressOf(backend)(), path: "/v2" }) });
		const client = newClient(proxy);
		const result = await runCase([backend, proxy, client], (test) => {
			test.use(backend).onConnection(
				"l",
				matching(({ path, query }) => path === "/v2" && query.a === "1")
			);
			test.use(client).connect({ path: "/public", query: { a: "1" } });
			test.use(backend).sendEvent("l", "news", { n: 1 });
			test.use(client).waitEvent("news", anyMessage).timeout(1000);
		});
		expect(result.error).toBeUndefined();
	});

	it.each<[string, string[] | undefined, string]>([
		["the first of the client", undefined, "v3"],
		["the first one that the proxy has, too", ["v1", "v2"], "v2"],
	])("T-WS-05: the client gets %s", async (_, protocols, expected) => {
		const backend = newServer("backend");
		const proxy = newServer("proxy", { ws: { protocols }, targetAddress: () => addressOf(backend)() });
		const client = newClient(proxy);
		const result = await runCase([backend, proxy, client], (test) => {
			const isExpected = matching(({ protocol }) => protocol === expected);
			test.use(backend).onConnection("b", isExpected);
			test.use(proxy).onConnection("p", isExpected);
			test.use(client).connect({ protocols: ["v3", "v2", "v1"] });
			test.use(backend).sendEvent("b", "news", { n: 1 });
			test.use(proxy).sendEvent("p", "news", { n: 2 });
			for (const expectedNumber of [1, 2]) {
				const matcher = ({ n }: { n: number }) => n === expectedNumber;
				test.use(client).waitEvent("news", { matcher }).timeout(1000);
			}
		});
		expect(result.error).toBeUndefined();
	});

	it("T-WS-05: a backend that chooses another subprotocol is reported", async () => {
		const port = await startWsServer(() => {}, { protocol: "v1" });
		const proxy = newServer("proxy", { targetAddress: { host: HOST, port } });
		const client = newClient(proxy);
		const result = await runCase([proxy, client], (test) => {
			test.use(client).connect({ protocols: ["v2", "v1"] });
			test.use(client).waitDisconnect(anyMessage).timeout(1000);
		});
		expect(result.failure?.code).toBe("ERR_UPSTREAM");
		expect(result.error).toContain('it chose the subprotocol "v1", but the client has got "v2"');
	});
});

describe("endings", () => {
	const bye = { code: 4001, message: "bye" };

	it("T-WS-06: the client gets code and text", async () => {
		const server = newServer();
		const client = newClient(server);
		const reasons: DisconnectReason[] = [];
		const result = await runAll(
			[server, client],
			testCase("bye", (test) => {
				test.use(server).onConnection("l");
				test
					.use(client)
					.onDisconnect()
					.assert((reason) => reasons.push(reason));
				test.use(client).connect();
				test.use(server).disconnect("l", bye);
				test
					.use(client)
					.waitDisconnect({ matcher: ({ code }) => code === 4001 })
					.timeout(1000)
					.assert((reason) => reasons.push(reason));
			})
		);
		expectPassed(result);
		expect(reasons).toEqual([bye, bye]);
	});

	it.each<[string, DisconnectReason | undefined, DisconnectReason]>([
		["code and text", bye, bye],
		["no code", undefined, {}],
	])("T-WS-06: a proxy passes %s on", async (_, reason, expected) => {
		const { backend, proxy, client } = newChain();
		const reasons: DisconnectReason[] = [];
		const result = await runCase([backend, proxy, client], (test) => {
			test.use(backend).onConnection("l");
			test.use(client).connect();
			test.use(backend).disconnect("l", reason);
			test
				.use(client)
				.waitDisconnect(anyMessage)
				.timeout(1000)
				.assert((seen) => reasons.push(seen));
		});
		expect(result.error).toBeUndefined();
		expect(reasons).toEqual([expected]);
	});

	it("T-WS-06: a client learns why a proxy has no backend", async () => {
		const port = await listen(http.createServer((_, response) => response.writeHead(503).end()));
		const proxy = newServer("proxy", { targetAddress: { host: HOST, port } });
		const client = newClient(proxy);
		const reasons: DisconnectReason[] = [];
		const result = await runCase([proxy, client], (test) => {
			test.use(client).connect();
			test
				.use(client)
				.waitDisconnect(anyMessage)
				.timeout(1000)
				.assert((seen) => reasons.push(seen));
		});
		expect(result.failure?.code).toBe("ERR_UPSTREAM");
		expect(reasons).toEqual([{ code: 1011, message: expect.stringContaining("503 Service Unavailable") }]);
	});

	it("T-WS-06: a connection that breaks fails the test, unless it is expected", async () => {
		const port = await startWsServer((socket) => setTimeout(() => socket.terminate(), 5));
		const client = newClient({ host: HOST, port });
		const result = await runAll(
			[client],
			testCase("waits for an event", (test) => {
				test.use(client).connect();
				test.use(client).waitEvent("news").timeout(1000);
			}),
			testCase("expects the end", (test) => {
				test.use(client).connect();
				test
					.use(client)
					.waitDisconnect(anyMessage)
					.timeout(1000)
					.assert(({ code }) => code === 1006);
			})
		);
		expect(result.testCases.map(({ failure }) => failure?.code)).toEqual(["ERR_CONNECTION_CLOSED", undefined]);
		expect(errorOf(result)).toContain("the connection broke without a close frame (1006)");
	});

	it("T-WS-07: a wrong code fails its test case where it is declared", async () => {
		const server = newServer();
		const client = newClient(server);
		const result = await runCase([server, client], (test) => {
			test.use(server).onConnection("l");
			test.use(client).connect();
			test.use(server).disconnect("l", { code: 1005 });
		});
		expect(result.failure).toMatchObject({ code: "ERR_INVALID_ARGUMENT", status: "broken" });
		expect(result.failure?.step).toBeUndefined();
		expect(result.error).toContain('AsyncServer "srv"');
	});

	it("T-WS-08: a client that never answers does not hold up the stop", async () => {
		const server = newServer();
		let stopAt = 0;
		await runCase([server], (test) => {
			act(test, async () => {
				await connectSilentClient(addressOf(server)().port);
				stopAt = performance.now();
			});
		});
		const elapsed = performance.now() - stopAt;
		expectCleanEnd(server);
		expect(elapsed).toBeGreaterThan(400);
		expect(elapsed).toBeLessThan(1000);
	});

	it.each([false, true])("T-WS-08: neither does one that never begins the handshake, TLS: %s", async (isSecure) => {
		const protocol = new WebSocketProtocol();
		const tls = isSecure ? { cert: CERT, key: KEY } : undefined;
		const server = await protocol.createServer({ listenAddress: { host: HOST, port: 0 }, tls });
		const { connect } = await import("node:net");
		const socket = connect({ host: HOST, port: server.address?.port ?? 0 });
		const closed = new Promise((resolve) => socket.on("error", () => {}).once("close", resolve));
		await new Promise((resolve) => socket.once("connect", resolve));
		await new Promise((resolve) => setTimeout(resolve, 20));
		const startedAt = performance.now();
		await server.stop();
		await closed;
		expect(performance.now() - startedAt).toBeLessThan(400);
	});
});

describe("connecting", () => {
	it("T-WS-09: a server that refuses the handshake is named with its status", async () => {
		const port = await listen(http.createServer((_, response) => response.writeHead(401).end("no")));
		const client = newClient({ host: HOST, port });
		const result = await runCase([client], (test) => test.use(client).connect());
		expect(result.failure).toMatchObject({
			code: "ERR_CONNECT",
			error: { details: { component: "cli", address: `${HOST}:${port}`, code: 401 } },
		});
		expect(result.error).toContain("the server answered the handshake with 401 Unauthorized");
	});

	it("T-WS-09: nobody listens", async () => {
		const client = newClient({ host: HOST, port: 1 });
		const result = await runCase([client], (test) => test.use(client).connect());
		expect(result.failure?.code).toBe("ERR_CONNECT");
		expect(result.error).toContain(`could not connect to ${HOST}:1: connect ECONNREFUSED`);
	});

	it("T-WS-09: a server that does not answer the handshake", async () => {
		const port = await listen(http.createServer(() => {}));
		const client = newClient({ host: HOST, port }, { ws: { timeout: 100 } });
		const result = await runCase([client], (test) => test.use(client).connect());
		expect(result.failure).toMatchObject({ code: "ERR_CONNECT_TIMEOUT", error: { details: { timeout: 100 } } });
	});

	it("T-WS-09: the subprotocols of the options are offered", async () => {
		const server = newServer("srv", { ws: { protocols: "v1" } });
		const client = newClient(server, { ws: { protocols: ["v2", "v1"] } });
		const result = await runCase([server, client], (test) => {
			test.use(server).onConnection(
				"l",
				matching(({ protocol }) => protocol === "v1")
			);
			test.use(client).connect();
			test.use(server).sendEvent("l", "news", { n: 1 });
			test.use(client).waitEvent("news", anyMessage).timeout(1000);
		});
		expect(result.error).toBeUndefined();
	});
});

describe("maxLength", () => {
	const large = { n: 1, text: "x".repeat(2000) };

	it("T-WS-13: a server refuses a message that is too large", async () => {
		const server = newServer("srv", { ws: { maxLength: 1000 } });
		const client = newClient(server);
		const reasons: DisconnectReason[] = [];
		const result = await runCase([server, client], (test) => {
			test
				.use(client)
				.onDisconnect()
				.assert((reason) => reasons.push(reason));
			test.use(client).connect();
			test.use(client).sendMessage("ping", large);
			test.use(client).waitDisconnect(anyMessage).timeout(1000);
		});
		expect(reasons).toEqual([{ code: 1009 }]);
		expect(result.failure?.code).toBe("ERR_FRAME_TOO_LARGE");
		expect(result.error).toContain('AsyncServer "srv": message of more than 1000 bytes is larger than 1000 bytes');
	});

	it("T-WS-13: a client refuses an event that is too large", async () => {
		const server = newServer();
		const client = newClient(server, { ws: { maxLength: 1000 } });
		const result = await runCase([server, client], (test) => {
			test.use(server).onConnection("l");
			test.use(client).connect();
			test.use(server).sendEvent("l", "news", large);
			test.use(client).waitEvent("news").timeout(1000);
		});
		expect(result.failure).toMatchObject({
			code: "ERR_CONNECTION_CLOSED",
			error: { cause: { code: "ERR_FRAME_TOO_LARGE", details: { limit: 1000, limitName: "maxLength" } } },
		});
	});

	it("T-WS-13: the other side gets code 1009", async () => {
		const codes: number[] = [];
		const port = await startWsServer((socket) => {
			socket.on("close", (code) => codes.push(code));
			socket.send("x".repeat(2000));
		});
		const { ended } = record(await connectAdapter(port, { maxLength: 1000 }));
		expect(await ended).toMatchObject({ code: 1009, error: { code: "ERR_FRAME_TOO_LARGE" } });
		await expect.poll(() => codes).toEqual([1009]);
	});
});
