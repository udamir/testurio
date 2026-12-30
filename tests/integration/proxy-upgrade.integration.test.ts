/**
 * T-28: an HTTP proxy passes a WebSocket on.
 */

import { once } from "node:events";
import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";
import { buffer } from "node:stream/consumers";
import {
	HttpProtocol,
	type HttpProtocolOptions,
	Server,
	type ServerOptions,
	type TestCaseBuilder,
	TestScenario,
	type TlsConfig,
	testCase,
} from "testurio";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { type ClientOptions, WebSocket, WebSocketServer } from "ws";
import { CERT, call, HOST, KEY, listen, startBackend, startRawServer } from "../helpers/http-peers";

type Refusal = { status: number; text: string };

/** A server with a WebSocket that answers with an echo */
async function startEcho({ tls, refuse }: { tls?: boolean; refuse?: Refusal } = {}) {
	const requests: http.IncomingMessage[] = [];
	const sockets: WebSocket[] = [];
	const plain: http.RequestListener = (_, response) => void response.end("plain");
	const server = tls ? https.createServer({ cert: CERT, key: KEY }, plain) : http.createServer(plain);
	const echo = new WebSocketServer({ noServer: true, handleProtocols: (names) => [...names][0] });
	server.on("upgrade", (request, socket, head) => {
		requests.push(request);
		if (refuse) {
			const { status, text } = refuse;
			const lines = [`HTTP/1.1 ${status} No`, "X-Why: secret", `Content-Length: ${text.length}`];
			socket.end(`${lines.join("\r\n")}\r\n\r\n${text}`);
			return;
		}
		echo.handleUpgrade(request, socket, head, (peer) => {
			sockets.push(peer);
			// Together with the answer of the handshake
			peer.send("welcome");
			peer.on("message", (data, isBinary) => peer.send(data, { binary: isBinary }));
			peer.on("error", () => {});
		});
	});
	return { port: await listen(server), requests, sockets };
}

type ProxyOptions = Partial<Pick<ServerOptions<HttpProtocol>, "tls" | "targetTls">> & {
	targetPort?: number | (() => number);
	protocol?: HttpProtocolOptions;
};

async function startProxy({ targetPort, protocol = {}, ...options }: ProxyOptions) {
	const host = options.targetTls ? "localhost" : HOST;
	const target = typeof targetPort === "function" ? targetPort : () => targetPort ?? 0;
	const proxy = new Server("proxy", {
		protocol: new HttpProtocol(protocol),
		listenAddress: { host: HOST, port: 0 },
		...(targetPort !== undefined && { targetAddress: () => ({ host, port: target() }) }),
		...options,
	});
	await proxy.start();
	onTestFinished(() => proxy.stop());
	return { proxy, port: proxy.address.port };
}

/** What has arrived, so that a message that comes with the handshake is not lost */
function connect(url: string, options: ClientOptions = {}, protocols: string[] = []) {
	const socket = new WebSocket(url, protocols, options);
	const received: string[] = [];
	const errors: Error[] = [];
	socket.on("message", (data) => received.push(String(data)));
	socket.on("error", (error) => errors.push(error));
	const closed = new Promise<number>((resolve) => socket.on("close", resolve));
	onTestFinished(() => socket.terminate());
	return { socket, received, errors, closed };
}

const got = (received: string[], text: string) => vi.waitFor(() => expect(received).toContain(text), 3000);

describe("T-28: a WebSocket through an HTTP proxy", () => {
	it("works in both directions, with what comes together with the handshake", async () => {
		const backend = await startEcho();
		const { port } = await startProxy({ targetPort: backend.port });
		const headers = { origin: "http://page.test", cookie: "a=b" };
		const { socket, received } = connect(`ws://${HOST}:${port}/ws?token=1&token=2`, { headers }, ["v2", "v1"]);
		await got(received, "welcome");
		socket.send("hello");
		await got(received, "hello");
		const large = "x".repeat(300_000);
		socket.send(large);
		await got(received, large);
		expect(socket.protocol).toBe("v2");
		const [request] = backend.requests;
		expect(request.url).toBe("/ws?token=1&token=2");
		expect(request.headers).toMatchObject({ ...headers, host: `${HOST}:${backend.port}`, upgrade: "websocket" });
	});

	it("closes one side when the other one closes, in both directions, also without a goodbye", async () => {
		const backend = await startEcho();
		const { port } = await startProxy({ targetPort: backend.port });
		const url = `ws://${HOST}:${port}/`;

		const byClient = connect(url);
		await got(byClient.received, "welcome");
		const serverSide = once(backend.sockets[0], "close");
		byClient.socket.close(4001, "bye");
		expect((await serverSide)[0]).toBe(4001);

		const byServer = connect(url);
		await got(byServer.received, "welcome");
		backend.sockets[1].close(4002);
		expect(await byServer.closed).toBe(4002);

		const lost = connect(url);
		await got(lost.received, "welcome");
		const noticed = once(backend.sockets[2], "close");
		lost.socket.terminate();
		await noticed;

		const dropped = connect(url);
		await got(dropped.received, "welcome");
		backend.sockets[3].terminate();
		expect(await dropped.closed).toBe(1006);
	});

	it("gives a refusal of the system to the client as it is", async () => {
		const backend = await startEcho({ refuse: { status: 403, text: "not you" } });
		const { port } = await startProxy({ targetPort: backend.port });
		const { socket, closed } = connect(`ws://${HOST}:${port}/`);
		const [, answer] = await once(socket, "unexpected-response");
		expect(answer.statusCode).toBe(403);
		expect(answer.headers["x-why"]).toBe("secret");
		expect(String(await buffer(answer))).toBe("not you");
		socket.terminate();
		await closed;
	});

	it("answers 502 for a system that is not there, and 504 for one that is silent", async () => {
		const closed = await startProxy({ targetPort: 1 });
		const missing = connect(`ws://${HOST}:${closed.port}/`);
		await missing.closed;
		expect(missing.errors[0].message).toContain("502");

		const silent = await startProxy({ targetPort: await startRawServer(() => {}), protocol: { timeout: 100 } });
		const waiting = connect(`ws://${HOST}:${silent.port}/`);
		await waiting.closed;
		expect(waiting.errors[0].message).toContain("504");
	});

	it("over TLS on both sides", async () => {
		const backend = await startEcho({ tls: true });
		const tls: TlsConfig = { enabled: true, cert: CERT, key: KEY };
		const { port } = await startProxy({ targetPort: backend.port, tls, targetTls: { enabled: true, ca: CERT } });
		const { socket, received } = connect(`wss://localhost:${port}/`, { ca: CERT });
		await got(received, "welcome");
		socket.send("safe");
		await got(received, "safe");
	});

	it("its end closes the open ones on both sides, also one in the handshake", async () => {
		const backend = await startEcho();
		const { proxy, port } = await startProxy({ targetPort: backend.port });
		const { received, closed } = connect(`ws://${HOST}:${port}/`);
		await got(received, "welcome");
		const serverSide = once(backend.sockets[0], "close");
		await proxy.stop();
		expect(await closed).toBe(1006);
		await serverSide;

		let left = false;
		const silentPort = await startRawServer((socket) => socket.on("close", () => (left = true)));
		const other = await startProxy({ targetPort: silentPort });
		const pending = connect(`ws://${HOST}:${other.port}/`);
		await new Promise((resolve) => setTimeout(resolve, 100));
		await other.proxy.stop();
		await pending.closed;
		await vi.waitFor(() => expect(left).toBe(true));
	});

	it("goes to the new address after the target has changed, an open one stays", async () => {
		const [first, second] = [await startEcho(), await startEcho()];
		let current = first.port;
		const { proxy, port } = await startProxy({ targetPort: () => current });
		const old = connect(`ws://${HOST}:${port}/`);
		await got(old.received, "welcome");
		current = second.port;
		await proxy.resume();
		const next = connect(`ws://${HOST}:${port}/`);
		await got(next.received, "welcome");
		expect([first.sockets.length, second.sockets.length]).toEqual([1, 1]);
		old.socket.send("still here");
		await got(old.received, "still here");
	});
});

describe("T-28: a WebSocket that the system does not take, while a test case runs", () => {
	const HANDSHAKE = {
		connection: "Upgrade",
		upgrade: "websocket",
		"sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
		"sec-websocket-version": "13",
	};
	const go = { method: "GET", path: "/go" } as const;

	/** One request to a proxy while a test case runs, and what became of both */
	async function ask(
		targetPort: number,
		headers: Record<string, string>,
		{
			hooks,
			leaveAfter,
		}: { hooks?: (test: TestCaseBuilder, gateway: Server<HttpProtocol>) => void; leaveAfter?: number } = {}
	) {
		const gateway = new Server("gateway", {
			protocol: new HttpProtocol({ timeout: 300 }),
			listenAddress: { host: HOST, port: 0 },
			targetAddress: { host: HOST, port: targetPort },
		});
		const session = new TestScenario({ name: "upgrade", components: [gateway] }).session();
		await session.start();
		const running = session.runTestCase(
			testCase("waits", (test) => {
				test
					.use(gateway)
					.onRequest("go", go)
					.mockResponse(() => ({ code: 200 }));
				hooks?.(test, gateway);
				test.use(gateway).waitRequest("go", go).timeout(5000);
			})
		);
		const { port } = gateway.address;
		await new Promise((resolve) => setTimeout(resolve, 50));
		const signal = leaveAfter === undefined ? undefined : AbortSignal.timeout(leaveAfter);
		const client = await call({ port, path: "/ws?token=abc", headers, signal }).then(
			({ status, body }) => ({ status, text: String(body) }),
			() => "no answer"
		);
		await call({ port, path: "/go" });
		const { status, error } = await running;
		const run = await session.stop();
		return { client, status, error: error?.split("\n")[0], passed: run.passed };
	}

	const systems = {
		"is not there": { start: async () => 1, code: 502, reason: "connect ECONNREFUSED" },
		"is silent": { start: () => startRawServer(() => {}), code: 504, reason: "no response within 300 ms" },
		"ends the connection instead of an answer": {
			start: () => startRawServer((socket) => socket.end()),
			code: 502,
			reason: "socket hang up",
		},
		"breaks off in its answer": {
			start: () => startRawServer((socket) => socket.end("HTTP/1.1 101 Switch")),
			code: 502,
			reason: "Parse Error|socket hang up",
		},
		"breaks off in the text of its refusal": {
			start: () => startRawServer("HTTP/1.1 403 No\r\nContent-Length: 100\r\n\r\nnot"),
			code: undefined,
			reason: "aborted",
		},
	};

	it.each(Object.entries(systems))("it %s", async (_, { start, code, reason }) => {
		const port = await start();
		const plain = await ask(port, {});
		const socket = await ask(port, HANDSHAKE);
		expect(socket).toEqual(plain);
		expect(socket).toMatchObject({ status: "broken", passed: false });
		expect(socket.client).toEqual(code ? { status: code, text: expect.stringContaining("backend") } : "no answer");
		expect(socket.error).toMatch(
			new RegExp(`^Proxy "gateway": backend 127.0.0.1:${port} failed for "GET /ws": .*${reason}`)
		);
	});

	it("a system that has failed is not asked again", async () => {
		let asked = 0;
		const port = await startRawServer((socket) => {
			asked++;
			socket.end();
		});
		expect(await ask(port, HANDSHAKE)).toMatchObject({ client: { status: 502 }, status: "broken" });
		expect(asked).toBe(1);
	});

	it("it says no: the client gets that answer, and the test case goes on", async () => {
		const backend = await startEcho({ refuse: { status: 401, text: "who are you" } });
		expect(await ask(backend.port, HANDSHAKE)).toEqual({
			client: { status: 401, text: "who are you" },
			status: "passed",
			error: undefined,
			passed: true,
		});
	});

	it("the client leaves before the answer: nobody is told", async () => {
		const port = await startRawServer(() => {});
		const result = await ask(port, HANDSHAKE, { leaveAfter: 100 });
		expect(result).toMatchObject({ client: "no answer", status: "passed", passed: true });
	});

	it("a hook can answer in its place, as for any other request", async () => {
		const result = await ask(1, HANDSHAKE, {
			hooks: (test, gateway) =>
				test
					.use(gateway)
					.onRequest("ws", { method: "GET", path: "/ws" })
					.mockResponse(() => ({ code: 503 })),
		});
		expect(result).toMatchObject({ client: { status: 503 }, status: "passed", passed: true });
	});
});

it("T-28: a connection does not make Node warn about listeners", async () => {
	const seen: string[] = [];
	const note = ({ name }: Error) => seen.push(name);
	process.on("warning", note);
	onTestFinished(() => void process.off("warning", note));
	const backend = await startEcho();
	const { port } = await startProxy({ targetPort: backend.port });
	const { received, socket, closed } = connect(`ws://${HOST}:${port}/`);
	await got(received, "welcome");
	socket.close();
	await closed;
	expect(seen).toEqual([]);
});

describe("T-28: what stays as it was", () => {
	const upgrade = (protocol: string) => ({ connection: "Upgrade", upgrade: protocol });

	it("a mock without a target answers with its hook", async () => {
		const { proxy, port } = await startProxy({});
		proxy.getAddresses();
		const answer = await call({ port, path: "/ws", headers: upgrade("websocket") });
		expect(answer.status).toBe(404);
	});

	it("another upgrade is a request like any other: Java asks for h2c each time", async () => {
		const backend = await startBackend();
		const { port } = await startProxy({ targetPort: backend.port });
		const answer = await call({ port, method: "POST", path: "/a", headers: upgrade("h2c"), body: "{}" });
		expect([answer.status, String(answer.body)]).toEqual([200, '{"a":1}']);
		expect(backend.seen[0].headers.upgrade).toBeUndefined();
		expect(String(backend.seen[0].body)).toBe("{}");
	});

	it("a connection that has had a request can still be upgraded", async () => {
		const backend = await startEcho();
		const { port } = await startProxy({ targetPort: backend.port });
		const socket = net.connect(port, HOST);
		onTestFinished(() => void socket.destroy());
		const parts: string[] = [];
		socket.on("data", (part) => parts.push(part.toString("latin1")));
		socket.write("GET /page HTTP/1.1\r\nHost: a\r\n\r\n");
		await vi.waitFor(() => expect(parts.join("")).toContain("plain"));
		const lines = ["GET / HTTP/1.1", "Host: a", "Connection: Upgrade", "Upgrade: WebSocket"];
		const key = ["Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Version: 13", "", ""];
		socket.write([...lines, ...key].join("\r\n"));
		await vi.waitFor(() => expect(parts.join("")).toMatch(/101 Switching Protocols[\s\S]*welcome/));
	});
});
