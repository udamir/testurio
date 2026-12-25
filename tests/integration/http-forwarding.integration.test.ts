/**
 * A proxy made of the two HTTP adapters, as a Server with a target address uses them. The ids are those
 * of the contract: P passes through, H is changed by hooks, T is TLS, E are errors.
 */

import * as http from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import type { HttpRequest, HttpResponse, TlsConfig } from "testurio";
import { Client, HttpProtocol, Server, TestScenario, TesturioError, testCase } from "testurio";
import { describe, expect, it, onTestFinished } from "vitest";
import { endToEnd, forwardedHeaders } from "../../packages/core/src/protocols/http/headers";
import { createNodeClient } from "../../packages/core/src/protocols/http/node-client";
import { startNodeServer } from "../../packages/core/src/protocols/http/node-server";
import { getFreePort } from "../helpers/free-port";
import { type Backend, CERT, call, HOST, KEY, startBackend, startRawServer, startServer } from "../helpers/http-peers";

type Hook<T> = (message: T) => T | "drop" | undefined | Promise<T | "drop" | undefined>;

interface ProxyOptions {
	request?: Hook<HttpRequest>;
	response?: Hook<HttpResponse>;
	/** Answer of the proxy itself */
	mock?: (request: HttpRequest) => HttpResponse;
	timeout?: number;
	tls?: TlsConfig;
	targetTls?: TlsConfig;
}

async function startProxy(targetPort: number, options: ProxyOptions = {}) {
	const { request: onRequest, response: onResponse, mock, timeout, tls, targetTls } = options;
	const errors: unknown[] = [];
	const targetAddress = { host: targetTls ? "localhost" : HOST, port: targetPort };
	const client = await new HttpProtocol({ timeout }).createClient({ targetAddress, tls: targetTls });
	onTestFinished(() => client.close());
	const server = await startServer(
		async (received, { signal }, type) => {
			const request = (await onRequest?.(received)) ?? received;
			if (request === "drop") return { kind: "drop" };
			if (mock) return { kind: "answer", response: mock(request) };
			const answer = await client
				.request<HttpRequest, HttpResponse>(type, request, { received, signal })
				.catch((error: unknown) => {
					errors.push(error);
					throw error;
				});
			const response = (await onResponse?.(answer)) ?? answer;
			return response === "drop" ? { kind: "drop" } : { kind: "answer", response, received: answer };
		},
		{ tls }
	);
	return { port: server.port, errors, stop: () => server.stop() };
}

type Answer = (req: http.IncomingMessage, res: http.ServerResponse) => unknown;

async function setUp(
	answer?: Answer,
	options?: ProxyOptions
): Promise<{ port: number; errors: unknown[] } & Pick<Backend, "seen" | "server">> {
	const { port, seen, server } = await startBackend(answer);
	return { ...(await startProxy(port, options)), seen, server };
}

const JSON_BODY = {
	method: "POST",
	headers: { "content-type": "application/json", "content-length": "7" },
	body: '{"a":1}',
};
const replyGzip: Answer = (_, res) => {
	const headers = { "content-type": "application/json", "content-encoding": "gzip" };
	res.writeHead(200, headers).end(gzipSync('{ "a": 1 }', { level: 1 }));
};

// A hook that only looks must not change anything either
describe.each<[string, ProxyOptions | undefined]>([
	["without a hook", undefined],
	["with hooks that only look", { request: () => undefined, response: () => undefined }],
	[
		"with hooks that return a copy",
		{ request: (message) => ({ ...message }), response: (message) => ({ ...message }) },
	],
])("HTTP forwarding %s", (_, hooks) => {
	it("P01, P02: query and encoded path", async () => {
		const { port, seen } = await setUp(undefined, hooks);
		const targets = ["/s?a=1&a=2&x=%2F+&e=", "/u/a%2Fb%20%D0%B6", "/a%20b?x=1&x=2&y=%2F", "/a?", "/a?b?c", "/%zz"];
		for (const path of targets) await call({ port, path });
		expect(seen.map(({ url }) => url)).toEqual(targets);
	});

	it("P03, P04, P22: request bodies", async () => {
		const { port, seen } = await setUp(undefined, hooks);
		const body = '{ "a" : 1.0 }\n';
		const headers = { "content-type": "application/json", "content-length": String(body.length) };
		await call({ port, method: "POST", headers, body });
		await call({ port, method: "POST", headers: { "content-type": "text/plain" }, chunks: ["ab", "cd"] });
		const chunked = { "transfer-encoding": "chunked", "content-type": "text/plain" };
		await call({ port, method: "DELETE", headers: chunked, chunks: ["abcd"] });
		expect(seen.map((request) => request.body.toString())).toEqual([body, "abcd", "abcd"]);
		for (const request of seen) expect(request.headers).not.toHaveProperty("transfer-encoding");
	});

	it("P05: 1 MB of bytes in both directions", async () => {
		const bytes = Buffer.alloc(1 << 20, Buffer.from([0, 255, 128, 10, 13]));
		const { port, seen } = await setUp((_, res) => res.end(bytes), hooks);
		const { body } = await call({ port, method: "PUT", headers: { "content-length": bytes.length }, body: bytes });
		expect(body.equals(bytes)).toBe(true);
		expect(seen[0].body.equals(bytes)).toBe(true);
	});

	it.each<[string, Record<string, string>, string | Buffer]>([
		["P06", { "content-type": "application/json" }, '{\n  "a": 1\n}\n'],
		["P07", { "content-type": "application/json", "content-encoding": "gzip" }, gzipSync('{ "a": 1 }', { level: 1 })],
		["P08", { "content-type": "text/html" }, "<b>x</b>"],
		["P15", { "content-length": "0" }, ""],
		["broken text", { "content-type": "text/plain" }, Buffer.from([255, 254, 97])],
		["broken gzip", { "content-type": "text/plain", "content-encoding": "gzip" }, "x"],
	])("%s: response body", async (_, headers, expected) => {
		const { port } = await setUp((_, res) => res.writeHead(200, headers).end(expected), hooks);
		const response = await call({ port });
		expect(response.body).toEqual(Buffer.from(expected));
		expect(response.headers).toMatchObject({ ...headers, "content-length": String(expected.length) });
		expect(response.headers).not.toHaveProperty("transfer-encoding");
	});

	it("P09, P10, P11, P18: status, reason and headers", async () => {
		const headers = ["Set-Cookie", "a=1", "Set-Cookie", "b=2", "X-ReS", "1", "Location", "/next"];
		const { port, seen } = await setUp((_, res) => res.writeHead(302, "Short And Stout", headers).end(), hooks);
		const response = await call({ port, headers: { "X-ReQ": ["1", "2"] } });
		expect(response).toMatchObject({ status: 302, reason: "Short And Stout" });
		expect(response.headers).toMatchObject({ "set-cookie": ["a=1", "b=2"], location: "/next" });
		expect(response.rawHeaders).toContain("X-ReS");
		// P17: repeated ones stay repeated
		expect(seen[0].rawHeaders.filter((item) => item === "X-ReQ")).toHaveLength(2);
		expect(seen).toHaveLength(1);
	});

	it("P12, P13, P14: responses without a body", async () => {
		const { port } = await setUp((req, res) => {
			if (req.method === "HEAD") res.writeHead(200, { "content-length": 1234 }).end();
			else res.writeHead(req.url === "/304" ? 304 : 204, { etag: '"x"' }).end();
		}, hooks);
		const noContent = await call({ port });
		expect(noContent).toMatchObject({ status: 204, complete: true, headers: { etag: '"x"' } });
		for (const name of ["content-length", "transfer-encoding"]) expect(noContent.headers).not.toHaveProperty(name);
		expect(await call({ port, path: "/304" })).toMatchObject({ status: 304, headers: { etag: '"x"' } });
		const head = await call({ port, method: "HEAD" });
		expect(head).toMatchObject({ status: 200, headers: { "content-length": "1234" }, complete: true });
		expect(head.body.length).toBe(0);
	});

	it("P19, P20: headers of a connection stay on it, the host is the one of the backend", async () => {
		const response = ["Connection", "close, X-Hop", "X-Hop", "1", "Proxy-Authenticate", "x", "X-End", "1"];
		const { port, seen, server } = await setUp((_, res) => res.writeHead(200, response).end("{}"), hooks);
		const headers = { connection: "keep-alive, X-Hop", "x-hop": "1", te: "trailers", "proxy-authorization": "x" };
		const answer = await call({ port, headers: { ...headers, "keep-alive": "timeout=9", "x-end": "1" } });
		const address = server.address();
		expect(seen[0].headers).toEqual({
			host: `${HOST}:${typeof address === "object" ? address?.port : ""}`,
			connection: "keep-alive",
			"x-end": "1",
		});
		expect(answer.headers).toMatchObject({ "x-end": "1" });
		for (const name of ["x-hop", "proxy-authenticate"]) expect(answer.headers).not.toHaveProperty(name);
	});

	it("P21, P23: Expect: 100-continue, and GET without a body", async () => {
		const { port, seen } = await setUp(undefined, hooks);
		const status = await new Promise((resolve, reject) => {
			const headers = { expect: "100-continue", "content-length": 4, "content-type": "text/plain" };
			const request = http.request({ host: HOST, port, method: "POST", agent: false, headers });
			request.on("continue", () => request.end("abcd"));
			request.on("response", (res) => resolve(res.resume().statusCode));
			request.on("error", reject);
			request.flushHeaders();
		});
		await call({ port });
		expect(status).toBe(200);
		expect(seen[0].body.toString()).toBe("abcd");
		expect(seen[0].headers).not.toHaveProperty("expect");
		for (const name of ["content-length", "transfer-encoding"]) expect(seen[1].headers).not.toHaveProperty(name);
	});

	it.each([
		"Content-Length: 2\r\n\r\nok",
		"Transfer-Encoding: chunked\r\n\r\n2\r\nok\r\n0\r\nX-T: 1\r\n\r\n",
	])("a backend that announces trailers: %j", async (rest) => {
		const { port } = await startProxy(await startRawServer(`HTTP/1.1 200 OK\r\nTrailer: X-T\r\n${rest}`), hooks);
		expect(await call({ port })).toMatchObject({ status: 200, body: Buffer.from("ok"), complete: true });
	});
});

describe("HTTP forwarding with a change", () => {
	const change =
		<T extends object>(changes: Partial<T>): Hook<T> =>
		(message) => ({ ...message, ...changes });

	it("H01: hooks see the parsed messages", async () => {
		const requests: HttpRequest[] = [];
		const responses: HttpResponse[] = [];
		const { port } = await setUp(replyGzip, {
			request: (message) => void requests.push(message),
			response: (message) => void responses.push(message),
		});
		await call({ ...JSON_BODY, port, path: "/p?q=1" });
		expect(requests[0]).toMatchObject({ method: "POST", path: "/p", query: { q: "1" }, body: { a: 1 } });
		expect(responses[0]).toMatchObject({ code: 200, body: { a: 1 }, headers: { "content-encoding": "gzip" } });
	});

	it.each<[string, Hook<HttpRequest>]>([
		["in a copy", change<HttpRequest>({ body: { a: "ж longer" } })],
		["in place", (message) => void Object.assign(message.body as object, { a: "ж longer" })],
	])("H02: a request body changed %s", async (_, request) => {
		const { port, seen } = await setUp(undefined, { request });
		await call({ ...JSON_BODY, port });
		expect(seen[0].body.toString()).toBe('{"a":"ж longer"}');
		expect(seen[0].headers).toMatchObject({ "content-length": "17", "content-type": "application/json" });
		expect(seen[0].headers).not.toHaveProperty("transfer-encoding");
	});

	it("H03: method, path, query and headers", async () => {
		const { port, seen } = await setUp(undefined, {
			request: ({ headers, ...rest }) => {
				const { "x-old": _, ...kept } = headers ?? {};
				return { ...rest, method: "PUT", path: "/other", query: { z: "1" }, headers: { ...kept, "X-New": ["1", "2"] } };
			},
		});
		await call({ ...JSON_BODY, port, path: "/a?b", headers: { ...JSON_BODY.headers, "X-Old": "1", "X-Kept": "1" } });
		expect(seen[0]).toMatchObject({ method: "PUT", url: "/other?z=1", body: Buffer.from('{"a":1}') });
		expect(seen[0].headers).toMatchObject({ "x-new": "1, 2", "x-kept": "1", "content-length": "7" });
		expect(seen[0].headers).not.toHaveProperty("x-old");
		expect(seen[0].rawHeaders).toContain("X-Kept");
	});

	it.each<[string, Answer]>([
		["H04: with a length", (_, res) => res.writeHead(200, { "content-length": 2 }).end("ab")],
		[
			"H05: chunked",
			(_, res) => {
				res.write("ab");
				res.end("cd");
			},
		],
		["H06: compressed", replyGzip],
	])("%s: a response body is changed", async (_, answer) => {
		const { port } = await setUp(answer, { response: change<HttpResponse>({ body: { a: "ж longer" } }) });
		const { headers, body, complete } = await call({ port });
		expect(body.toString()).toBe('{"a":"ж longer"}');
		expect(headers).toMatchObject({ "content-length": "17", "content-type": "application/json" });
		for (const name of ["transfer-encoding", "content-encoding"]) expect(headers).not.toHaveProperty(name);
		expect(complete).toBe(true);
	});

	it("H08: status and headers", async () => {
		const { port } = await setUp(undefined, {
			response: ({ headers, body }) => ({ code: 503, headers: { ...headers, "set-cookie": ["a=1", "b=2"] }, body }),
		});
		const response = await call({ port });
		expect(response).toMatchObject({ status: 503, reason: "Service Unavailable", body: Buffer.from('{"a":1}') });
		expect(response.headers).toMatchObject({ "set-cookie": ["a=1", "b=2"], "content-length": "7" });
	});

	it("H08: a response without a body gets one, and loses it", async () => {
		const { port } = await setUp((req, res) => (req.url === "/204" ? res.writeHead(204).end() : res.end("abc")), {
			response: ({ code }) => (code === 204 ? { code: 200, body: { a: 1 } } : { code: 204 }),
		});
		expect(await call({ port, path: "/204" })).toMatchObject({ status: 200, body: Buffer.from('{"a":1}') });
		const empty = await call({ port });
		expect(empty).toMatchObject({ status: 204, body: Buffer.alloc(0) });
		expect(empty.headers).not.toHaveProperty("content-length");
	});

	it("H09, H10: the proxy answers itself, the backend is not asked", async () => {
		const { port, seen } = await setUp(undefined, {
			mock: ({ path }) =>
				path === "/204" ? { code: 204 } : { code: 201, headers: { "content-type": "text/plain" }, body: "hello" },
		});
		expect(await call({ port })).toMatchObject({ status: 201, body: Buffer.from("hello") });
		expect(await call({ port, path: "/204", method: "DELETE" })).toMatchObject({ status: 204 });
		expect(await call({ port, method: "HEAD" })).toMatchObject({ status: 201, headers: { "content-length": "5" } });
		expect(seen).toEqual([]);
	});

	it("H11: hooks may take their time", async () => {
		const { port } = await setUp(undefined, {
			request: (message) => sleep(30, message),
			response: (message) => sleep(30, message),
		});
		const start = performance.now();
		expect(await call({ port })).toMatchObject({ status: 200 });
		expect(performance.now() - start).toBeGreaterThanOrEqual(58);
	});

	it.each<[string, ProxyOptions, number]>([
		["H12: the request", { request: () => "drop" }, 0],
		["H13: the response", { response: () => "drop" }, 1],
	])("%s is dropped", async (_, options, count) => {
		const { port, seen } = await setUp(undefined, options);
		await expect(call({ port })).rejects.toMatchObject({ code: "ECONNRESET" });
		expect(seen).toHaveLength(count);
	});
});

describe("HTTP forwarding: TLS", () => {
	const serverTls = { cert: CERT, key: KEY };

	it("T01: on the side of the client", async () => {
		const { port } = await setUp(undefined, { tls: serverTls });
		expect(await call({ port, tls: true })).toMatchObject({ status: 200, body: Buffer.from('{"a":1}') });
	});

	it("T02, T04: on the side of the backend, with a certificate of the proxy", async () => {
		const tls = { ...serverTls, ca: CERT, requestCert: true };
		const { port: targetPort } = await startBackend(undefined, { tls });
		const { port } = await startProxy(targetPort, { targetTls: { ca: CERT, ...serverTls } });
		expect(await call({ port })).toMatchObject({ status: 200 });
	});

	it("T03: an unknown backend gets no request", async () => {
		const { port: targetPort, seen } = await startBackend(undefined, { tls: serverTls });
		const { port, errors } = await startProxy(targetPort, { targetTls: { enabled: true } });
		expect(await call({ port })).toMatchObject({ status: 502 });
		expect(errors).toMatchObject([{ code: "ERR_UPSTREAM", details: { code: "DEPTH_ZERO_SELF_SIGNED_CERT" } }]);
		expect(seen).toEqual([]);
	});
});

describe("HTTP forwarding: failures", () => {
	it("E01: a backend that refuses gives 502", async () => {
		const targetPort = await getFreePort();
		const { port, errors } = await startProxy(targetPort);
		const { status, body } = await call({ port });
		expect(status).toBe(502);
		expect(body.toString()).toContain("ECONNREFUSED");
		expect(errors).toMatchObject([{ code: "ERR_UPSTREAM", details: { address: `${HOST}:${targetPort}` } }]);
	});

	it("E02: a slow backend gives 504", async () => {
		const { port, errors } = await setUp(() => {}, { timeout: 50 });
		expect(await call({ port })).toMatchObject({ status: 504 });
		expect(errors).toMatchObject([{ code: "ERR_UPSTREAM", message: expect.stringContaining("within 50 ms") }]);
	});

	it("E03: a backend that breaks off in the body closes the connection", async () => {
		const targetPort = await startRawServer("HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\npart");
		const { port, errors } = await startProxy(targetPort);
		await expect(call({ port })).rejects.toMatchObject({ code: "ECONNRESET" });
		expect(errors).toMatchObject([{ code: "ERR_UPSTREAM" }]);
	});

	it("E04: the request to the backend ends when the client leaves", async () => {
		const controller = new AbortController();
		const closed = new Promise((resolve) => {
			void setUp((req) => {
				req.socket.on("close", resolve);
				controller.abort();
			}).then(({ port }) => call({ port, signal: controller.signal }).catch(() => {}));
		});
		await closed;
	});

	it("E05: a backend that has restarted gets the next POST", async () => {
		const first = await startBackend();
		const { port } = await startProxy(first.port);
		await call({ ...JSON_BODY, port });
		await new Promise((done) => {
			first.server.close(done);
			first.server.closeAllConnections();
		});
		const second = await startBackend(undefined, { port: first.port });
		expect(await call({ ...JSON_BODY, port })).toMatchObject({ status: 200 });
		expect(second.seen).toHaveLength(1);
	});

	it("E06: stops at once, also with a kept connection of a client", async () => {
		const { port: targetPort } = await startBackend();
		const { port, stop } = await startProxy(targetPort);
		const agent = new http.Agent({ keepAlive: true });
		onTestFinished(() => agent.destroy());
		await call({ port, agent });
		const start = performance.now();
		await stop();
		expect(performance.now() - start).toBeLessThan(100);
	});
});

describe("HTTP forwarding of streams", () => {
	it("P16, E03: the parts of a response arrive while the backend still writes", async () => {
		let end: () => void = () => {};
		const { port: targetPort } = await startBackend((req, res) => {
			res.writeHead(200, { "content-type": "text/event-stream" }).write("data: 1\n\n");
			end = () => (req.url === "/breaks" ? req.socket.destroy() : res.end("data: 2\n\n"));
		});
		const client = createNodeClient({ host: HOST, port: targetPort, maxConnections: 4 });
		const server = await startNodeServer({ host: HOST, port: 0 }, async (request, signal) => {
			const answer = await client.send({ ...request, headers: forwardedHeaders(request.headers) }, signal);
			return { ...answer, headers: endToEnd(answer.headers) };
		});
		onTestFinished(async () => {
			client.close();
			await server.close();
		});

		for (const path of ["/", "/breaks"]) {
			const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
				http.get({ host: HOST, port: server.port, path, agent: false }, resolve).on("error", reject);
			});
			const parts: string[] = [];
			const read = async () => {
				for await (const part of response) {
					parts.push(String(part));
					end();
				}
			};
			if (path === "/") await read();
			else await expect(read()).rejects.toMatchObject({ code: "ECONNRESET" });
			expect(parts).toEqual(path === "/" ? ["data: 1\n\n", "data: 2\n\n"] : ["data: 1\n\n"]);
		}
	});
});

describe("Server with a target address", () => {
	it("forwards the query and the bytes, and records a failed backend in the test", async () => {
		const { port: targetPort, seen, server } = await startBackend();
		const protocol = new HttpProtocol();
		const proxyPort = await getFreePort();
		const proxy = new Server("gateway", {
			protocol,
			listenAddress: { host: HOST, port: proxyPort },
			targetAddress: { host: HOST, port: targetPort },
		});
		const client = new Client("api", { protocol, targetAddress: { host: HOST, port: proxyPort } });
		const run = (code: number) => {
			const test = testCase("get", (test) => {
				const api = test.use(client);
				api.request("get", { method: "GET", path: "/a?b=1&c=%2F" });
				api.onResponse("get").assert((response) => response.code === code);
			});
			return new TestScenario({ name: "proxy", components: [proxy, client] }).run(test);
		};

		expect(await run(200)).toMatchObject({ passed: true });
		expect(seen[0].url).toBe("/a?b=1&c=%2F");

		await new Promise((done) => {
			server.close(done);
			server.closeAllConnections();
		});
		expect(await run(502)).toMatchObject({ passed: false });
		expect(proxy.getUnhandledErrors()[0]).toBeInstanceOf(TesturioError);
		expect(proxy.getUnhandledErrors()[0]).toMatchObject({ code: "ERR_UPSTREAM" });
	});
});
