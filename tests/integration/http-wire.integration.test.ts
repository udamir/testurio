/**
 * HTTP messages of the client and the server as they are on the connection.
 */

import * as https from "node:https";
import { brotliCompressSync, gzipSync } from "node:zlib";
import type { HttpRequest, HttpResponse } from "testurio";
import { TimeoutError, TransportError } from "testurio";
import { describe, expect, it } from "vitest";
import { getFreePort } from "../helpers/free-port";
import {
	CERT,
	call,
	createClient,
	failureOf,
	HOST,
	KEY,
	listen,
	type SeenRequest,
	startBackend,
	startRawServer,
	startServer,
} from "../helpers/http-peers";

const GET = { method: "GET", path: "/" };
const JSON_TYPE = "application/json";
const BYTES_TYPE = "application/octet-stream";

describe("client: TLS", () => {
	const serverTls = { cert: CERT, key: KEY };

	it("T-HTC-01: trusts its own authority, or everything when it is told to", async () => {
		const { port } = await startBackend(undefined, { tls: serverTls });
		const target = { host: "localhost", port };

		const trusting = await createClient({ ...target, tls: { ca: CERT } });
		expect(await trusting.request(GET)).toMatchObject({ code: 200, body: { a: 1 } });

		const strict = await createClient({ ...target, tls: { enabled: true } });
		const error = await failureOf(strict.request(GET));
		expect(error).toBeInstanceOf(TransportError);
		expect(error).toMatchObject({ code: "ERR_TLS_VERIFY", details: { address: `localhost:${port}`, operation: "op" } });
		expect(error.message).toContain(`localhost:${port}`);
		expect(error.message).toContain("tls.ca");

		const careless = await createClient({ ...target, tls: { insecureSkipVerify: true } });
		expect(await careless.request(GET)).toMatchObject({ code: 200 });
	});

	it("T-HTC-01: a server without TLS is not trusted either", async () => {
		const { port } = await startBackend();
		const client = await createClient({ port, tls: { insecureSkipVerify: true } });
		expect(await failureOf(client.request(GET))).toMatchObject({ code: "ERR_TLS_VERIFY" });
	});

	it("T-HTC-02: shows its certificate to a server that asks for one", async () => {
		const subjects: unknown[] = [];
		const server = https.createServer({ ...serverTls, ca: CERT, requestCert: true }, (req, res) => {
			if ("getPeerCertificate" in req.socket && typeof req.socket.getPeerCertificate === "function") {
				subjects.push(req.socket.getPeerCertificate().subject.CN);
			}
			res.end();
		});
		const port = await listen(server);
		const target = { host: "localhost", port };

		const known = await createClient({ ...target, tls: { ca: CERT, cert: CERT, key: KEY } });
		expect(await known.request(GET)).toMatchObject({ code: 200 });
		expect(subjects).toEqual(["localhost"]);

		const unknown = await createClient({ ...target, tls: { ca: CERT } });
		const error = await failureOf(unknown.request(GET));
		expect(error.code).toBe("ERR_REQUEST_FAILED");
		expect(error.message).toMatch(/certificate required/i);
	});

	it("refuses wrong TLS options before it connects", async () => {
		await expect(createClient({ port: 1, tls: { ca: "./ca.pem" } })).rejects.toMatchObject({
			code: "ERR_INVALID_TLS",
		});
		await expect(startServer({ code: 200 }, { tls: {} })).rejects.toMatchObject({ code: "ERR_INVALID_TLS" });
	});
});

describe("client: requests", () => {
	it.each([
		["0", 0, "0"],
		["false", false, "false"],
		["an empty string", "", '""'],
		["null", null, "null"],
		["an empty object", {}, "{}"],
		["an empty array", [], "[]"],
		["a string", "a", '"a"'],
	])("T-HTC-03: sends %s", async (_, body, expected) => {
		await withBackend(async ({ client, seen }) => {
			await client.request({ method: "POST", path: "/", body });
			expect(seen[0].body.toString()).toBe(expected);
			expect(seen[0].headers).toMatchObject({ "content-type": JSON_TYPE, "content-length": String(expected.length) });
		});
	});

	it.each(["POST", "GET"])("T-HTC-03: sends nothing for undefined, %s", async (method) => {
		await withBackend(async ({ client, seen }) => {
			await client.request({ method, path: "/", body: undefined });
			expect(seen[0].body.length).toBe(0);
			expect(seen[0].headers).not.toHaveProperty("content-type");
			expect(seen[0].headers).not.toHaveProperty("transfer-encoding");
			expect(seen[0].headers["content-length"]).toBe(method === "POST" ? "0" : undefined);
		});
	});

	it("T-HTC-06: one Content-Type, the one of the user", async () => {
		await withBackend(async ({ client, seen }) => {
			await client.request({ method: "POST", path: "/", headers: { "content-type": "text/plain" }, body: "a b" });
			const type = "application/json; charset=x";
			await client.request({ method: "POST", path: "/", headers: { "Content-Type": type }, body: "a b" });
			const types = seen.map(({ rawHeaders }) =>
				rawHeaders.filter((_, i) => /^content-type$/i.test(rawHeaders[i - 1]))
			);
			expect(types).toEqual([["text/plain"], [type]]);
			expect(seen.map(({ body }) => body.toString())).toEqual(["a b", '"a b"']);
		});
	});

	it("sends bytes, repeated headers, the query and unicode paths", async () => {
		await withBackend(async ({ client, seen }) => {
			const headers = { "X-Name": ["1", "2"], host: "virtual.test", "content-length": "99" };
			await client.request({ method: "put", path: "/п?a=1", headers, body: new Uint8Array([0, 255]) });
			expect(seen[0]).toMatchObject({ method: "PUT", url: "/%D0%BF?a=1", body: Buffer.from([0, 255]) });
			expect(seen[0].headers).toMatchObject({
				"content-type": BYTES_TYPE,
				"content-length": "2",
				host: "virtual.test",
			});
			expect(seen[0].rawHeaders.filter((item) => item === "X-Name")).toHaveLength(2);
		});
	});

	it("explains a request that cannot be sent", async () => {
		await withBackend(async ({ client, seen }) => {
			const circular: Record<string, unknown> = {};
			circular.self = circular;
			const cases = [
				{ method: "POST", path: "/", body: circular },
				{ method: "POST", path: "/", headers: { "bad name": "1" } },
				{ method: "GET", path: "" },
			];
			const codes = [];
			for (const request of cases) codes.push((await failureOf(client.request(request))).code);
			expect(codes).toEqual(["ERR_ENCODE", "ERR_REQUEST_FAILED", "ERR_REQUEST_FAILED"]);
			expect(seen).toEqual([]);
		});
	});
});

describe("client: responses", () => {
	it("T-HTC-04: Set-Cookie is an array, other repeated headers are joined", async () => {
		const lines = ["HTTP/1.1 200 OK", "Set-Cookie: a=1", "Set-Cookie: b=2", "X-A: 1", "X-A: 2", "Content-Length: 0"];
		const port = await startRawServer(`${lines.join("\r\n")}\r\n\r\n`);
		const { headers } = await (await createClient({ port })).request(GET);
		expect(headers).toMatchObject({ "set-cookie": ["a=1", "b=2"], "x-a": "1, 2" });
	});

	it("T-HTC-05: returns a redirect", async () => {
		const { port, seen } = await startBackend((_, res) => res.writeHead(302, { location: "/next" }).end());
		const response = await (await createClient({ port })).request(GET);
		expect(response).toMatchObject({ code: 302, headers: { location: "/next" } });
		expect(seen).toHaveLength(1);
	});

	it("T-HTC-07: does not ask for compression, and leaves a compressed body as it is", async () => {
		const compressed = gzipSync('{"a":1}');
		const headers = { "content-type": JSON_TYPE, "content-encoding": "gzip" };
		const { port, seen } = await startBackend((_, res) => res.writeHead(200, headers).end(compressed));
		const response = await (await createClient({ port })).request(GET);
		expect(response.headers).toMatchObject({ "content-encoding": "gzip" });
		expect(response.body).toEqual(new Uint8Array(compressed));
		expect(seen[0].headers).not.toHaveProperty("accept-encoding");
	});

	it.each<[string | undefined, string | Uint8Array, unknown]>([
		[JSON_TYPE, '{"a":1}', { a: 1 }],
		["application/problem+json; charset=utf-8", '{"a":1}', { a: 1 }],
		["text/plain", "1", "1"],
		["text/html", "<b>é</b>", "<b>é</b>"],
		["application/xml", "<a/>", "<a/>"],
		[undefined, "1", "1"],
		[BYTES_TYPE, new Uint8Array([0, 255]), new Uint8Array([0, 255])],
		["image/png", "x", new Uint8Array([120])],
		[JSON_TYPE, "{broken", "{broken"],
		[JSON_TYPE, "", undefined],
		["text/plain", "", undefined],
	])("T-HTC-08: %s %j", async (type, bytes, expected) => {
		await withBackend(
			async ({ client }) => expect((await client.request(GET)).body).toEqual(expected),
			type ? { "content-type": type } : {},
			bytes
		);
	});
});

describe("client: failures", () => {
	it("T-HTC-12: refused, on a name with one or more addresses", async () => {
		const port = await getFreePort();
		for (const host of [HOST, "localhost"]) {
			const error = await failureOf((await createClient({ host, port })).request(GET));
			expect(error).toBeInstanceOf(TransportError);
			expect(error).toMatchObject({
				code: "ERR_REQUEST_FAILED",
				details: { address: `${host}:${port}`, operation: "op", code: "ECONNREFUSED" },
				cause: { code: "ECONNREFUSED" },
			});
			expect(error.message).toContain("ECONNREFUSED");
		}
	});

	it("T-HTC-12: unknown host", async () => {
		const client = await createClient({ host: "nowhere.invalid", port: 80 });
		const error = await failureOf(client.request(GET));
		expect(error).toMatchObject({ code: "ERR_REQUEST_FAILED", details: { address: "nowhere.invalid:80" } });
		expect(error.details.code).toMatch(/ENOTFOUND|EAI_AGAIN/);
	});

	it("T-HTC-12: a body that breaks off", async () => {
		const port = await startRawServer("HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\npart");
		const error = await failureOf((await createClient({ port })).request(GET));
		expect(error).toMatchObject({ code: "ERR_REQUEST_FAILED", details: { code: "ECONNRESET" } });
		expect(error.message).toContain("before the body was complete");
	});

	it("T-HTC-12: a malformed response", async () => {
		const port = await startRawServer("this is no HTTP\r\n\r\n");
		const error = await failureOf((await createClient({ port })).request(GET));
		expect(error).toMatchObject({ code: "ERR_REQUEST_FAILED", details: { address: `${HOST}:${port}` } });
		expect(error.details.code).toMatch(/^HPE_/);
	});

	it("T-HTC-13: the limit of the protocol covers headers and body", async () => {
		const closed: Array<Promise<unknown>> = [];
		const { port } = await startBackend((req, res) => {
			closed.push(new Promise((resolve) => req.socket.on("close", resolve)));
			if (req.url === "/part") res.writeHead(200, { "content-length": 100 }).write("part");
		});
		const client = await createClient({ port }, { timeout: 100 });

		const start = performance.now();
		const late = await failureOf(client.request(GET));
		expect(performance.now() - start).toBeGreaterThanOrEqual(95);
		expect(late).toBeInstanceOf(TimeoutError);
		expect(late).toMatchObject({ code: "ERR_REQUEST_TIMEOUT", details: { timeout: 100, address: `${HOST}:${port}` } });
		expect(late.message).toContain("within 100 ms");
		expect(late.message).not.toContain("incomplete");

		const incomplete = await failureOf(client.request({ method: "GET", path: "/part" }));
		expect(incomplete.code).toBe("ERR_REQUEST_TIMEOUT");
		expect(incomplete.message).toContain("body incomplete");
		await Promise.all(closed);
	});

	it("the limit and the signal of a request come before the one of the protocol", async () => {
		const { port } = await startBackend(() => {});
		const client = await createClient({ port });
		expect(await failureOf(client.request({ ...GET, timeout: 20 }))).toMatchObject({ details: { timeout: 20 } });
		expect(await failureOf(client.request(GET, { timeout: 30 }))).toMatchObject({ details: { timeout: 30 } });

		const controller = new AbortController();
		const request = failureOf(client.request(GET, { signal: controller.signal }));
		controller.abort(new Error("the test case has ended"));
		expect((await request).message).toContain("the test case has ended");
		expect((await failureOf(client.request(GET, { signal: controller.signal }))).code).toBe("ERR_REQUEST_FAILED");
	});
});

describe("server", () => {
	it("T-HTS-03: speaks HTTPS, and survives a client that does not", async () => {
		const server = await startServer({ code: 200, body: 1 }, { tls: { cert: CERT, key: KEY } });
		const { port } = server;
		expect(await call({ port, tls: true })).toMatchObject({ status: 200 });
		await expect(call({ port })).rejects.toThrow();
		expect(await call({ port, tls: true })).toMatchObject({ status: 200 });
	});

	it.each<[string, Partial<HttpResponse>, string, string | undefined]>([
		["a string as text", { headers: { "content-type": "text/plain" }, body: "a" }, "a", "text/plain"],
		["a string without type", { body: "a" }, '"a"', JSON_TYPE],
		["a Buffer", { body: Buffer.from("a") }, "a", BYTES_TYPE],
		["a Uint8Array", { body: new Uint8Array([97]) }, "a", BYTES_TYPE],
		["bytes with a type", { headers: { "Content-Type": "image/png" }, body: new Uint8Array([97]) }, "a", "image/png"],
		["an object", { body: { a: 1 } }, '{"a":1}', JSON_TYPE],
		["null", { body: null }, "null", JSON_TYPE],
		["0", { body: 0 }, "0", JSON_TYPE],
		["undefined", {}, "", undefined],
	])("T-HTS-09: answers with %s", async (_, response, expected, type) => {
		await withServer({ code: 200, ...response }, async (port) => {
			const { headers, body } = await call({ port });
			expect(body.toString()).toBe(expected);
			expect(headers["content-type"]).toBe(type);
			expect(headers["content-length"]).toBe(String(expected.length));
			expect(headers).not.toHaveProperty("transfer-encoding");
		});
	});

	it.each([204, 205, 304])("T-HTS-10: status %i has no body", async (code) => {
		await withServer({ code, headers: { etag: '"1"' }, body: undefined }, async (port, client) => {
			const { status, headers, body } = await call({ port });
			expect({ status, length: body.length, etag: headers.etag }).toEqual({ status: code, length: 0, etag: '"1"' });
			for (const name of ["content-type", "transfer-encoding"]) expect(headers).not.toHaveProperty(name);
			// The length of an answer without content, RFC 9110 15.3.6
			expect(headers["content-length"]).toBe(code === 205 ? "0" : undefined);
			expect(await client.request(GET)).toMatchObject({ code, body: undefined });
		});
		await withServer({ code, body: { a: 1 } }, async (port) => {
			const response = await call({ port });
			expect(response).toMatchObject({ status: code, body: Buffer.alloc(0), complete: true });
			expect(response.headers).not.toHaveProperty("content-type");
		});
	});

	it("T-HTS-10: HEAD has the length of the body that GET has", async () => {
		await withServer({ code: 200, body: { a: 1 } }, async (port, client) => {
			const { headers, body } = await call({ port, method: "HEAD" });
			expect(headers["content-length"]).toBe("7");
			expect(body.length).toBe(0);
			expect(await client.request({ method: "HEAD", path: "/" })).toMatchObject({ code: 200, body: undefined });
			expect(await client.request(GET)).toMatchObject({ body: { a: 1 } });
		});
	});

	it("T-HTS-11: an array is one header line for each value", async () => {
		await withServer({ code: 200, headers: { "set-cookie": ["a=1", "b=2"] } }, async (port) => {
			const { rawHeaders } = await call({ port });
			expect(rawHeaders.filter((item) => item === "set-cookie")).toHaveLength(2);
			expect(rawHeaders).toEqual(expect.arrayContaining(["a=1", "b=2"]));
		});
	});

	const big = { list: Array.from({ length: 50_000 }, (_, i) => ({ id: i, text: "x".repeat(80) })) };
	it.each<[string, string | undefined, string | Uint8Array, unknown]>([
		["5 MB JSON", JSON_TYPE, JSON.stringify(big), big],
		["empty JSON", JSON_TYPE, "", undefined],
		["broken JSON", JSON_TYPE, "{broken", "{broken"],
		["a form", "application/x-www-form-urlencoded", "a=1&b=2", "a=1&b=2"],
		["bytes", BYTES_TYPE, new Uint8Array([0, 255]), new Uint8Array([0, 255])],
		["JSON without type", undefined, '{"a":1}', { a: 1 }],
	])("T-HTS-16: reads %s", async (_, type, body, expected) => {
		await withServer({ code: 200 }, async (port, _client, requests) => {
			const headers = { "content-length": String(Buffer.byteLength(body)), ...(type && { "content-type": type }) };
			await call({ port, method: "POST", headers, body });
			expect(requests[0].body).toEqual(expected);
			expect(requests[0].headers?.["content-type"]).toBe(type);
		});
	});

	it("T-HTS-16: reads a chunked and a compressed body", async () => {
		await withServer({ code: 200 }, async (port, _client, requests) => {
			await call({ port, method: "POST", headers: { "content-type": "text/plain" }, chunks: ["ab", "cd"] });
			const headers = { "content-type": JSON_TYPE, "content-encoding": "br" };
			await call({ port, method: "POST", headers, body: brotliCompressSync('{"a":1}') });
			expect(requests.map(({ body }) => body)).toEqual(["abcd", { a: 1 }]);
		});
	});

	it("T-HTS-20: reports the address on which it listens", async () => {
		const addressOf = async (host: string) => {
			const { address, port } = await startServer({ code: 200 }, { listenAddress: { host, port: 0 } });
			expect(port).toBeGreaterThan(0);
			expect(address?.port).toBe(port);
			return address?.host;
		};
		expect(await addressOf(HOST)).toBe(HOST);
		expect(await addressOf("::1")).toBe("::1");
		expect([HOST, "::1"]).toContain(await addressOf("localhost"));
	});

	it("T-HTS-20: writes IPv6 addresses in brackets", async () => {
		const { port } = await startServer({ code: 200, body: "a" }, { listenAddress: { host: "::1", port: 0 } });
		const listenAddress = { host: "::1", port };
		await expect(startServer({ code: 200 }, { listenAddress })).rejects.toMatchObject({
			code: "ERR_COMPONENT_START",
			details: { address: `[::1]:${port}` },
			message: expect.stringContaining("EADDRINUSE"),
		});
		const client = await createClient({ host: "::1", port });
		expect(await client.request(GET)).toMatchObject({ code: 200, body: "a" });
	});

	it("closes the connection without an answer when the handler drops the request", async () => {
		const { port } = await startServer(() => ({ kind: "drop" }));
		await expect(call({ port })).rejects.toMatchObject({ code: "ECONNRESET" });
	});

	it("answers 500 when a handler fails or gives an answer that cannot be sent", async () => {
		const circular: Record<string, unknown> = {};
		circular.self = circular;
		const answers: Record<string, () => HttpResponse> = {
			"/throws": () => {
				throw new Error("no luck");
			},
			"/circular": () => ({ code: 200, body: circular }),
			"/header": () => ({ code: 200, headers: { "bad name": "1" } }),
			"/status": () => ({ code: 1000 }),
		};
		const { port } = await startServer(({ path }) => ({ kind: "answer", response: answers[path]() }));
		for (const path of Object.keys(answers)) expect(await call({ port, path })).toMatchObject({ status: 500 });
		expect(JSON.parse((await call({ port, path: "/throws" })).body.toString())).toEqual({ error: "no luck" });
	});

	it("tells the handler when the client leaves", async () => {
		let left: (reason: unknown) => void = () => {};
		const hasLeft = new Promise((resolve) => {
			left = resolve;
		});
		const controller = new AbortController();
		const { port } = await startServer(async (_, { signal }) => {
			signal?.addEventListener("abort", () => left(signal.reason));
			controller.abort();
			await hasLeft;
			return { kind: "answer", response: { code: 200 } };
		});
		await expect(call({ port, signal: controller.signal })).rejects.toThrow("aborted");
		expect(await hasLeft).toBeInstanceOf(Error);
	});
});

type Client = Awaited<ReturnType<typeof createClient>>;

async function withBackend(
	run: (peers: { client: Client; seen: SeenRequest[] }) => Promise<void>,
	headers: Record<string, string> = {},
	body: string | Uint8Array = ""
): Promise<void> {
	const { port, seen } = await startBackend((_, res) => res.writeHead(200, headers).end(body));
	await run({ client: await createClient({ port }), seen });
}

async function withServer(
	response: HttpResponse,
	run: (port: number, client: Client, requests: HttpRequest[]) => Promise<void>
): Promise<void> {
	const requests: HttpRequest[] = [];
	const { port } = await startServer((request) => {
		requests.push(request);
		return { kind: "answer", response };
	});
	await run(port, await createClient({ port }), requests);
}
