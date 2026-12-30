/**
 * A Server with targetAddress between a client and a backend. The checks P, H, T and E are a contract
 * that each HTTP proxy has to keep: P passes through, H is changed by hooks, T is TLS, E are errors.
 */

import * as http from "node:http";
import * as net from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { gunzipSync, gzipSync } from "node:zlib";
import {
	Client,
	HttpProtocol,
	type HttpProtocolOptions,
	type HttpRequest,
	type HttpResponse,
	Server,
	type ServerOptions,
	type TestCaseResult,
} from "testurio";
import { describe, expect, it, onTestFinished } from "vitest";
import { createNodeClient } from "../../packages/core/src/protocols/http/node-client";
import { startNodeServer } from "../../packages/core/src/protocols/http/node-server";
import { type Backend, type CallOptions, CERT, call, HOST, KEY, listen, startBackend } from "../helpers/http-peers";
import { act, runCase, runCases, warningsOf } from "../helpers/run-case";

type Answer = Parameters<typeof startBackend>[0];
type Steps = ReturnType<Server<HttpProtocol>["createStepBuilder"]>;

interface SetUp {
	answer?: Answer;
	/** Hooks of the proxy */
	hooks?: (proxy: Steps) => void;
	protocol?: HttpProtocolOptions;
	options?: Partial<Pick<ServerOptions, "tls" | "targetTls" | "targetAddress">>;
	backendTls?: Parameters<typeof startBackend>[1];
}

interface Peers {
	port: number;
	backend: Backend;
	seen: Backend["seen"];
	/** A request through the proxy */
	ask(options?: Omit<CallOptions, "port">): ReturnType<typeof call>;
}

/** Runs `work` in a test case while the proxy is up. The result is that of the test case. */
async function through(work: (peers: Peers) => Promise<unknown>, setUp: SetUp = {}): Promise<TestCaseResult> {
	const backend = await startBackend(setUp.answer, setUp.backendTls);
	const isTls = setUp.options?.targetTls?.enabled ?? setUp.options?.tls?.enabled;
	const proxy = new Server("proxy", {
		protocol: new HttpProtocol(setUp.protocol),
		listenAddress: { host: HOST, port: 0 },
		targetAddress: { host: isTls ? "localhost" : HOST, port: backend.port },
		...setUp.options,
	});
	return runCase([proxy], (test) => {
		setUp.hooks?.(test.use(proxy));
		act(test, () => {
			const { port } = proxy.address;
			return work({ port, backend, seen: backend.seen, ask: (options) => call({ port, ...options }) });
		});
	});
}

/** As `through()`, for a test case that passes without a warning */
async function passes(work: (peers: Peers) => Promise<unknown>, setUp?: SetUp): Promise<void> {
	const result = await through(work, setUp);
	expect(result.passed, result.error).toBe(true);
	expect(result.warnings).toEqual([]);
}

const ROOT = { method: "GET", path: "/" } as const;
const JSON_TYPE = { "content-type": "application/json" };
const post = (body = '{"a":1}') => ({ method: "POST", headers: JSON_TYPE, body });
const onPost = { method: "POST", path: "/" } as const;
const zipped = gzipSync('{"a":1}', { level: 1 });
const answerZipped: Answer = (_, res) =>
	res.writeHead(200, { ...JSON_TYPE, "content-encoding": "gzip", "content-length": zipped.length }).end(zipped);

describe("T-HTX-01: passes messages on as they came", () => {
	it("P01, P02: query and encoded path", () =>
		passes(async ({ ask, seen }) => {
			await ask({ path: "/s?a=1&a=2&x=%2F+&e=" });
			await ask({ path: "/u/a%2Fb%20%D0%B6" });
			expect(seen.map(({ url }) => url)).toEqual(["/s?a=1&a=2&x=%2F+&e=", "/u/a%2Fb%20%D0%B6"]);
		}));

	it("P03, P04, P22: request bodies", () =>
		passes(async ({ ask, seen }) => {
			await ask(post('{ "a" : 1.0 }\n'));
			await ask({ method: "POST", headers: { "content-type": "text/plain" }, chunks: ["ab", "cd"] });
			await ask({ method: "DELETE", headers: { "transfer-encoding": "chunked" }, chunks: ["abcd"] });
			expect(seen.map(({ body }) => body.toString())).toEqual(['{ "a" : 1.0 }\n', "abcd", "abcd"]);
		}));

	it("P05: 1 MB of bytes in both directions", () => {
		const bytes = Buffer.alloc(1 << 20, Buffer.from([0, 255, 128, 10, 13]));
		return passes(
			async ({ ask, seen }) => {
				const { body } = await ask({ method: "PUT", body: bytes });
				expect(body.equals(bytes)).toBe(true);
				expect(seen[0].body.equals(bytes)).toBe(true);
			},
			{ answer: (_, res) => res.writeHead(200, { "content-type": "application/octet-stream" }).end(bytes) }
		);
	});

	it("P06, P08: formatted JSON and HTML", () =>
		passes(
			async ({ ask }) => {
				expect((await ask({ path: "/json" })).body.toString()).toBe('{\n  "a": 1\n}\n');
				expect((await ask({ path: "/html" })).body.toString()).toBe("<b>x</b>");
			},
			{
				answer: (req, res) => {
					if (req.url === "/json") res.writeHead(200, JSON_TYPE).end('{\n  "a": 1\n}\n');
					else res.writeHead(200, { "content-type": "text/html" }).end("<b>x</b>");
				},
			}
		));

	it("P07: a compressed response", () =>
		passes(
			async ({ ask }) => {
				const { headers, body } = await ask();
				expect(headers["content-encoding"]).toBe("gzip");
				expect(gunzipSync(body).toString()).toBe('{"a":1}');
			},
			{ answer: answerZipped }
		));

	it("P09, P10, P11, P18: status, reason and headers", () =>
		passes(
			async ({ ask, seen }) => {
				const teapot = await ask({ headers: { "X-ReQ": "1" } });
				expect([teapot.status, teapot.reason]).toEqual([418, "Short And Stout"]);
				expect(teapot.headers["set-cookie"]).toEqual(["a=1", "b=2"]);
				expect(teapot.rawHeaders).toContain("X-ReS");
				expect(seen[0].rawHeaders).toContain("X-ReQ");
				const moved = await ask({ path: "/moved" });
				expect([moved.status, moved.headers.location]).toEqual([302, "/next"]);
			},
			{
				answer: (req, res) => {
					if (req.url === "/moved") res.writeHead(302, { location: "/next" }).end();
					else res.writeHead(418, "Short And Stout", { "set-cookie": ["a=1", "b=2"], "X-ReS": "1" }).end("{}");
				},
			}
		));

	it("P12, P13, P14, P15: responses without a body", () =>
		passes(
			async ({ ask }) => {
				const none = await ask({ path: "/204" });
				expect([none.status, none.body.length, none.headers["content-length"]]).toEqual([204, 0, undefined]);
				expect(none.headers["transfer-encoding"]).toBeUndefined();
				const same = await ask({ path: "/304" });
				expect([same.status, same.headers.etag, same.body.length]).toEqual([304, '"x"', 0]);
				const head = await ask({ method: "HEAD", path: "/head" });
				expect([head.status, head.headers["content-length"], head.body.length]).toEqual([200, "1234", 0]);
				const empty = await ask({ path: "/empty" });
				expect([empty.status, empty.body.length]).toEqual([200, 0]);
			},
			{
				answer: (req, res) => {
					if (req.url === "/204") res.writeHead(204).end();
					else if (req.url === "/304") res.writeHead(304, { etag: '"x"' }).end();
					else if (req.url === "/head") res.writeHead(200, { "content-length": 1234 }).end();
					else res.writeHead(200, { "content-length": 0 }).end();
				},
			}
		));

	it("P16: the parts of a response arrive while the backend still writes", async () => {
		// The streams below the hooks: a Server collects the body for its hooks
		const backend = await startBackend(async (_, res) => {
			res.writeHead(200, { "content-type": "text/event-stream" }).write("data: 1\n\n");
			await sleep(400);
			res.end("data: 2\n\n");
		});
		const client = createNodeClient({ host: HOST, port: backend.port, maxConnections: 1 });
		const server = await startNodeServer({ host: HOST, port: 0 }, async (request, signal) =>
			client.send({ ...request, body: undefined }, signal)
		);
		onTestFinished(async () => {
			client.close();
			await server.close();
		});
		const startTime = performance.now();
		const first = await new Promise<string>((done, fail) => {
			const request = http.get({ host: HOST, port: server.port, agent: false }, (res) =>
				res.once("data", (data: Buffer) => {
					done(data.toString());
					request.destroy();
				})
			);
			request.on("error", fail);
		});
		expect(first).toBe("data: 1\n\n");
		expect(performance.now() - startTime).toBeLessThan(350);
	});

	it("T-HTX-07, P17, P19, P20: headers of a connection stay on it, repeated ones stay repeated", () =>
		passes(
			async ({ ask, seen, backend }) => {
				const { headers } = await ask({
					headers: {
						connection: "keep-alive, X-Hop",
						"x-hop": "1",
						"keep-alive": "timeout=9",
						te: "trailers",
						"proxy-authorization": "x",
						"x-end": ["1", "2"],
					},
				});
				const [request] = seen;
				for (const name of ["x-hop", "keep-alive", "te", "proxy-authorization"]) {
					expect(request.headers).not.toHaveProperty(name);
				}
				expect(request.headers["x-end"]).toBe("1, 2");
				expect(request.rawHeaders.filter((name) => name === "x-end")).toHaveLength(2);
				expect(request.headers.host).toBe(`${HOST}:${backend.port}`);
				expect(headers).not.toHaveProperty("x-hop");
				expect(headers).not.toHaveProperty("proxy-authenticate");
			},
			{
				answer: (_, res) =>
					res.writeHead(200, { connection: "close, X-Hop", "x-hop": "1", "proxy-authenticate": "x" }).end("{}"),
			}
		));

	it("P21, P23: Expect: 100-continue, and GET without a body", () =>
		passes(async ({ ask, port, seen }) => {
			const status = await new Promise((done, fail) => {
				const headers = { expect: "100-continue", "content-length": 4, "content-type": "text/plain" };
				const request = http.request({ host: HOST, port, method: "POST", agent: false, headers }, (res) => {
					res.resume().on("end", () => done(res.statusCode));
				});
				request.on("continue", () => request.end("abcd")).on("error", fail);
				request.flushHeaders();
			});
			await ask();
			expect([status, seen[0].body.toString()]).toEqual([200, "abcd"]);
			expect(seen[1].headers).not.toHaveProperty("content-length");
			expect(seen[1].headers).not.toHaveProperty("transfer-encoding");
		}));
});

describe("T-HTX-01: hooks of the proxy", () => {
	it("H01: see the parsed request", async () => {
		let seen: HttpRequest | undefined;
		await passes(({ ask }) => ask({ ...post(), path: "/p?q=1", headers: { ...JSON_TYPE, "x-a": "1" } }), {
			hooks: (proxy) =>
				proxy.onRequest("p", { method: "POST", path: "/p" }).assert((request) => {
					seen = request;
				}),
		});
		expect(seen).toMatchObject({
			method: "POST",
			path: "/p",
			query: { q: "1" },
			body: { a: 1 },
			headers: { "x-a": "1" },
		});
	});

	it("get the query as an object, and send it on as it came until they change it", async () => {
		const queries: HttpRequest["query"][] = [];
		const change: Record<string, (request: HttpRequest) => Partial<HttpRequest>> = {
			"/body": () => ({ body: "new" }),
			"/path": () => ({ path: "/other" }),
			"/query": ({ query }) => ({ query: { ...query, x: "2 3" } }),
			"/none": () => ({ query: undefined }),
		};
		const text = "a=1&a=2&x=%2F+&e";
		await passes(
			async ({ ask, seen }) => {
				for (const path of Object.keys(change)) await ask({ path: `${path}?${text}` });
				await ask({ path: "/body" });
				const changed = "/query?a=1&a=2&x=2+3&e=";
				expect(seen.map(({ url }) => url)).toEqual([`/body?${text}`, `/other?${text}`, changed, "/none", "/body"]);
			},
			{
				hooks: (proxy) => {
					for (const path of Object.keys(change)) {
						proxy.onRequest(path, { method: "GET", path }).proxy((request) => {
							queries.push(request.query);
							return { ...request, ...change[path](request) };
						});
					}
				},
			}
		);
		expect(queries[0]).toEqual({ a: ["1", "2"], x: "/ ", e: "" });
		expect(queries[4]).toEqual({});
	});

	it("H02, H03: change the request", () =>
		passes(
			async ({ ask, seen }) => {
				await ask(post());
				const [{ method, url, headers, body }] = seen;
				expect([method, url, headers["x-new"]]).toEqual(["PUT", "/other?z=1", "1"]);
				expect(body.toString()).toBe('{"a":"ж longer"}');
				expect([headers["content-length"], headers["transfer-encoding"]]).toEqual(["17", undefined]);
			},
			{
				hooks: (proxy) =>
					proxy.onRequest("p", onPost).proxy((request) => ({
						...request,
						method: "PUT",
						path: "/other",
						query: { z: "1" },
						headers: { ...request.headers, "x-new": "1" },
						body: { a: "ж longer" },
					})),
			}
		));

	it("H04, H05, H08: change the response", () =>
		passes(
			async ({ ask }) => {
				const { status, headers, body, complete } = await ask();
				expect([status, headers["set-cookie"], complete]).toEqual([503, ["a=1", "b=2"], true]);
				expect(body.toString()).toBe('{"a":"ж longer"}');
				expect([headers["content-length"], headers["transfer-encoding"]]).toEqual(["17", undefined]);
			},
			{
				answer: (_, res) => {
					res.writeHead(200, JSON_TYPE).write('{"a"');
					res.end(":1}");
				},
				hooks: (proxy) =>
					proxy.onResponse("g", ROOT).transform((response) => ({
						...response,
						code: 503,
						headers: { ...response.headers, "set-cookie": ["a=1", "b=2"] },
						body: { a: "ж longer" },
					})),
			}
		));

	it("T-HTX-04, H06, H07: a compressed response is read, and only changed by a transform", async () => {
		const seen: unknown[] = [];
		await passes(
			async ({ ask }) => {
				const { body, headers } = await ask();
				expect(body.equals(zipped)).toBe(true);
				expect(headers["content-encoding"]).toBe("gzip");
			},
			{
				answer: answerZipped,
				hooks: (proxy) => proxy.onResponse("g", ROOT).assert((response) => seen.push(response.body)),
			}
		);
		await passes(
			async ({ ask }) => {
				const { body, headers } = await ask();
				expect(body.toString()).toBe('{"a":2}');
				expect([headers["content-encoding"], headers["content-length"]]).toEqual([undefined, "7"]);
			},
			{
				answer: answerZipped,
				hooks: (proxy) => proxy.onResponse("g", ROOT).transform((response) => ({ ...response, body: { a: 2 } })),
			}
		);
		expect(seen).toEqual([{ a: 1 }]);
	});

	it("H09, H10: answer instead of the backend", () =>
		passes(
			async ({ ask, seen }) => {
				const bytes = await ask({ path: "/bytes" });
				expect([bytes.status, [...bytes.body]]).toEqual([201, [0, 255]]);
				expect((await ask({ path: "/text" })).body.toString()).toBe("hello");
				const none = await ask({ path: "/none" });
				expect([none.status, none.body.length]).toEqual([204, 0]);
				const head = await ask({ path: "/text", method: "HEAD" });
				expect([head.status, head.body.length, head.complete]).toEqual([200, 0, true]);
				expect(seen).toEqual([]);
			},
			{
				hooks: (proxy) => {
					const text = { code: 200, headers: { "content-type": "text/plain" }, body: "hello" };
					proxy
						.onRequest("bytes", { method: "GET", path: "/bytes" })
						.mockResponse(() => ({ code: 201, body: Buffer.from([0, 255]) }));
					proxy.onRequest("text", { method: "GET", path: "/text" }).mockResponse(() => text);
					proxy.onRequest("head", { method: "HEAD", path: "/text" }).mockResponse(() => text);
					proxy.onRequest("none", { method: "GET", path: "/none" }).mockResponse(async () => ({ code: 204 }));
				},
			}
		));

	it("H11: may take their time", () =>
		passes(
			async ({ ask }) => {
				const startTime = performance.now();
				expect((await ask()).status).toBe(200);
				expect(performance.now() - startTime).toBeGreaterThanOrEqual(95);
			},
			{
				hooks: (proxy) => {
					proxy.onRequest("g", ROOT).delay(50);
					proxy.onResponse("g", ROOT).delay(50);
				},
			}
		));

	it("H12, H13: drop the request or the response", async () => {
		const failsWith = async (count: number, hooks: SetUp["hooks"]) =>
			passes(
				async ({ ask, seen }) => {
					await expect(ask()).rejects.toMatchObject({ code: "ECONNRESET" });
					expect(seen).toHaveLength(count);
				},
				{ hooks }
			);
		await failsWith(0, (proxy) => proxy.onRequest("g", ROOT).drop());
		await failsWith(1, (proxy) => proxy.onResponse("g", ROOT).drop());
	});

	it("a transform to nothing is an error of the test", async () => {
		// The types refuse it, JavaScript does not
		const none = () => JSON.parse("null");
		for (const [hooks, count] of [
			[(proxy: Steps) => proxy.onRequest("g", ROOT).transform(none), 0],
			[(proxy: Steps) => proxy.onResponse("g", ROOT).transform(none), 1],
		] as const) {
			const result = await through(
				async ({ ask, seen }) => {
					expect((await ask()).status).toBe(500);
					expect(seen).toHaveLength(count);
				},
				{ hooks }
			);
			expect(result.failure?.code).toBe("ERR_INVALID_ANSWER");
			expect(result.error).toContain('transform() of "g" returned null');
		}
	});
});

describe("T-HTX-01: errors", () => {
	it("T-HTX-06, E01, E02, E03: a backend that fails", async () => {
		const check = async (answer: Answer, expected: number | undefined, isMatched: boolean) => {
			let address = "";
			const result = await through(
				async ({ ask, backend }) => {
					address = `${HOST}:${backend.port}`;
					if (!answer) await new Promise((done) => backend.server.close(done));
					const response = await ask().catch(() => ({ status: undefined, complete: false }));
					if (expected) expect(response).toMatchObject({ status: expected, complete: true });
					else expect(response.complete).toBe(false);
				},
				{
					answer,
					protocol: { timeout: 200 },
					hooks: isMatched ? (proxy) => proxy.onRequest("g", ROOT).proxy() : undefined,
				}
			);
			expect(result.failure?.code).toBe("ERR_UPSTREAM");
			expect(result.error).toContain(`backend ${address} failed`);
		};
		for (const isMatched of [true, false]) {
			await check(undefined, 502, isMatched);
			await check(() => sleep(1000), 504, isMatched);
			await check(
				async (req, res) => {
					res.writeHead(200, { "content-length": 100 }).write("part");
					await sleep(20);
					req.socket.destroy();
				},
				undefined,
				isMatched
			);
		}
	});

	describe("T-29: an error of the client side of a proxy that is not one of its backend", () => {
		const startProxy = async () => {
			const backend = await startBackend();
			const protocol = new HttpProtocol();
			const createClient: typeof protocol.createClient = async (config) => {
				const client = await new HttpProtocol().createClient(config);
				return Object.assign(client, { request: () => Promise.reject(new Error("cannot send it")) });
			};
			return new Server("proxy", {
				protocol: Object.assign(protocol, { createClient }),
				listenAddress: { host: HOST, port: 0 },
				targetAddress: { host: HOST, port: backend.port },
			});
		};

		it.each([
			{ name: "no hook", hook: () => {} },
			{ name: "a hook that looks on", hook: (proxy: Steps) => proxy.onRequest("g", ROOT).assert(() => true) },
		])("T-29: $name: the test case fails with it, and the client gets 500", async ({ hook }) => {
			const proxy = await startProxy();
			const answers: unknown[] = [];
			const result = await runCase([proxy], (test) => {
				hook(test.use(proxy));
				act(test, async () => {
					const { status, body } = await call({ port: proxy.address.port });
					answers.push(status, body.toString());
				});
			});
			expect(answers).toEqual([500, '{"error":"cannot send it"}']);
			expect(result.passed).toBe(false);
			expect(result.error).toContain("cannot send it");
		});

		it("T-29: with a hook only its test case fails, without one each that runs at this time", async () => {
			const errorsOf = async (hook: (proxy: Steps) => void) => {
				const proxy = await startProxy();
				let isAsked = () => {};
				const asked = new Promise<void>((done) => {
					isAsked = done;
				});
				const result = await runCases([proxy], {
					first: (test) => {
						hook(test.use(proxy));
						act(test, () => call({ port: proxy.address.port }).then(isAsked));
					},
					second: (test) => {
						test.use(proxy);
						act(test, () => asked);
					},
				});
				return result.testCases.map(({ error }) => error?.includes("cannot send it") ?? false);
			};
			expect(await errorsOf((proxy) => proxy.onRequest("g", ROOT))).toEqual([true, false]);
			expect(await errorsOf(() => {})).toEqual([true, true]);
		});
	});

	it("E04: the request to the backend ends when the client leaves", async () => {
		let left: Promise<unknown> | undefined;
		await passes(
			async ({ port, seen }) => {
				const request = http.get({ host: HOST, port, agent: false }).on("error", () => {});
				await expect.poll(() => seen.length).toBe(1);
				request.destroy();
				expect(await Promise.race([left, sleep(700, "still open")])).toBe("left");
			},
			{
				hooks: (proxy) => proxy.onRequest("g", ROOT).proxy(),
				answer: (_, res) => {
					left = new Promise((done) => res.on("close", () => done("left")));
				},
			}
		);
	});

	it("E05: a backend that has restarted gets the next POST", () =>
		passes(async ({ ask, backend }) => {
			await ask();
			await new Promise((done) => {
				backend.server.close(done);
				backend.server.closeAllConnections();
			});
			await startBackend((_, res) => res.end("2"), { port: backend.port });
			const { status, body } = await ask(post("{}"));
			expect([status, body.toString()]).toEqual([200, "2"]);
		}));

	it("E06: stops at once with a kept connection of a client, and the port is free", async () => {
		const agent = new http.Agent({ keepAlive: true });
		onTestFinished(() => agent.destroy());
		let port = 0;
		const backend = await startBackend();
		const targetAddress = { host: HOST, port: backend.port };
		const proxy = new Server("p", {
			protocol: new HttpProtocol(),
			listenAddress: { host: HOST, port: 0 },
			targetAddress,
		});
		await proxy.start();
		port = proxy.address.port;
		await call({ port, agent });
		const startTime = performance.now();
		await proxy.stop();
		expect(performance.now() - startTime).toBeLessThan(100);
		await listen(net.createServer(), port);
	});
});

describe("T-HTX-01, T-HTX-09: TLS", () => {
	const own = { enabled: true, cert: CERT, key: KEY };
	const plain: Answer = (_, res) => res.end("plain");
	const secure: Answer = (_, res) => res.end("secure");

	it("T01: only on the side of the clients", () =>
		passes(async ({ ask }) => expect((await ask({ tls: true })).body.toString()).toBe("plain"), {
			answer: plain,
			options: { tls: own, targetTls: { enabled: false } },
		}));

	it("T02, T04: only on the side of the backend, with a certificate of the proxy", () =>
		passes(
			async ({ ask }) => {
				const { status, body } = await ask();
				expect([status, body.toString()]).toEqual([200, "localhost"]);
			},
			{
				backendTls: { tls: { cert: CERT, key: KEY, ca: CERT, requestCert: true } },
				options: { targetTls: { ...own, ca: CERT } },
				answer: (req, res) => {
					const { subject } = (req.socket as import("node:tls").TLSSocket).getPeerCertificate();
					res.end(subject.CN);
				},
			}
		));

	it("T03: a backend that is not trusted gets no request", async () => {
		const result = await through(
			async ({ ask, seen }) => {
				expect((await ask()).status).toBe(502);
				expect(seen).toEqual([]);
			},
			{ backendTls: { tls: { cert: CERT, key: KEY } }, options: { targetTls: { enabled: true } } }
		);
		expect(result.failure?.code).toBe("ERR_UPSTREAM");
	});

	it("each side has its own, and without targetTls both use tls", async () => {
		const backendTls = { tls: { cert: CERT, key: KEY } };
		for (const options of [{ tls: own, targetTls: { enabled: true, ca: CERT } }, { tls: { ...own, ca: CERT } }]) {
			await passes(async ({ ask }) => expect((await ask({ tls: true })).body.toString()).toBe("secure"), {
				answer: secure,
				backendTls,
				options,
			});
		}
	});
});

describe("messages and hooks", () => {
	it("T-HTX-02: the target is the same with and without a hook", async () => {
		const path = "/a%20b?x=1&x=2&y=%2F";
		for (const hooks of [undefined, (proxy: Steps) => proxy.onRequest("g", { method: "GET", path: "/a b" }).proxy()]) {
			await passes(
				async ({ ask, seen }) => {
					await ask({ path });
					expect(seen[0].url).toBe(path);
				},
				{ hooks }
			);
		}
	});

	it("T-HTX-03: bytes, one length, status and the case of headers in both directions", () => {
		const random = Buffer.from(Array.from({ length: 1 << 20 }, (_, index) => (index * 7919) & 255));
		const bodies: Array<[string, Buffer]> = [
			["application/json", Buffer.from('{ "a" : 1 }')],
			["application/json", Buffer.from('{\n\t"a": 1.0\n}\n')],
			["application/json", zipped],
			["text/html", Buffer.from("<b>ж</b>")],
			["application/octet-stream", random],
			["text/plain", Buffer.alloc(0)],
		];
		return passes(
			async ({ ask, seen }) => {
				for (const [index, [type, body]] of bodies.entries()) {
					const headers = { "Content-Type": type, "content-length": body.length, "X-CaSe": "1" };
					const response = await ask({ method: "POST", path: `/${index}`, headers, body });
					expect(response.body.equals(body)).toBe(true);
					expect(seen[index].body.equals(body)).toBe(true);
					expect(response.status).toBe(207);
					for (const { rawHeaders } of [response, seen[index]]) {
						expect(rawHeaders).toContain("X-CaSe");
						expect(rawHeaders.filter((name) => name.toLowerCase() === "content-length")).toHaveLength(1);
					}
				}
			},
			{
				answer: (req, res) => {
					const [type, body] = bodies[Number(req.url?.slice(1))];
					res.writeHead(207, { "Content-Type": type, "Content-Length": body.length, "X-CaSe": "1" }).end(body);
				},
			}
		);
	});

	it("T-HTX-05: onResponse() gets the response of the backend and changes that of the client", async () => {
		let seen: HttpResponse | undefined;
		await passes(
			async ({ ask }) => {
				const { status, body } = await ask();
				expect([status, body.toString()]).toEqual([200, '{"a":1,"b":2}']);
			},
			{
				hooks: (proxy) => {
					proxy.onRequest("g", ROOT).proxy();
					proxy
						.onResponse("g", ROOT)
						.assert((response) => {
							seen = response;
							return response.code === 200;
						})
						.transform((response) => ({ ...response, body: { ...(response.body as object), b: 2 } }));
				},
			}
		);
		expect(seen).toMatchObject({ code: 200, body: { a: 1 }, headers: { "content-type": "application/json" } });
	});

	it("T-HTX-08: what the hooks of a proxy decide", async () => {
		await passes(
			async ({ ask, seen }) => {
				await ask({ path: "/seen" });
				await expect(ask({ path: "/dropped" })).rejects.toMatchObject({ code: "ECONNRESET" });
				expect((await ask({ path: "/mocked" })).status).toBe(202);
				await ask({ path: "/other" });
				expect(seen.map(({ url }) => url)).toEqual(["/seen", "/other"]);
			},
			{
				hooks: (proxy) => {
					proxy.onRequest("seen", { method: "GET", path: "/seen" }).assert(() => true);
					proxy.onRequest("dropped", { method: "GET", path: "/dropped" }).drop();
					proxy.onRequest("mocked", { method: "GET", path: "/mocked" }).mockResponse(() => ({ code: 202 }));
				},
			}
		);
	});

	it("an assertion that fails in a proxy fails the test, but the request goes on", async () => {
		const result = await through(async ({ ask }) => expect((await ask()).status).toBe(200), {
			hooks: (proxy) => proxy.onRequest("g", ROOT).assert("never true", () => false),
		});
		expect(result.failure?.code).toBe("ERR_ASSERTION");
	});

	it("T-HTX-10: 50 parallel test cases with a matcher each see their own messages", async () => {
		const backend = await startBackend((req, res) => {
			res.writeHead(200, JSON_TYPE).end(JSON.stringify({ id: req.headers["x-id"] }));
		});
		const proxy = new Server("proxy", {
			protocol: new HttpProtocol(),
			listenAddress: { host: HOST, port: 0 },
			targetAddress: { host: HOST, port: backend.port },
		});
		const client = new Client("api", { protocol: new HttpProtocol(), targetAddress: () => proxy.address });
		const seen: string[] = [];
		const ids = Array.from({ length: 50 }, (_, index) => `t${index}`);
		const cases = ids.map((id) => {
			const matcher = (request: HttpRequest) => request.headers?.["x-id"] === id;
			const build: Parameters<typeof runCase>[1] = (test) => {
				const api = test.use(client);
				const hooks = test.use(proxy);
				hooks.onRequest("g", { ...ROOT, matcher }).assert((request) => {
					seen.push(`${id}: request of ${request.headers?.["x-id"]}`);
				});
				hooks.onResponse("g", { ...ROOT, matcher }).assert((response) => {
					seen.push(`${id}: response of ${(response.body as { id: string }).id}`);
				});
				api.request("g", { ...ROOT, headers: { "x-id": id } });
				api.onResponse("g").assert((response) => (response.body as { id: string }).id === id);
			};
			return [id, build] as const;
		});
		const result = await runCases([proxy, client], Object.fromEntries(cases));
		expect(result.passed, result.error).toBe(true);
		expect(result.testCases.flatMap(warningsOf)).toEqual([]);
		expect(seen.sort()).toEqual(ids.flatMap((id) => [`${id}: request of ${id}`, `${id}: response of ${id}`]).sort());
	});
});
