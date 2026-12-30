/**
 * Client and Server over HTTP: which response belongs to which request, which mock answers, and what a
 * test case is told about the rest.
 */

import { setTimeout as sleep } from "node:timers/promises";
import {
	type Address,
	BaseSyncProtocol,
	Client,
	HttpProtocol,
	type HttpRequest,
	type ISyncClientAdapter,
	Server,
	TestScenario,
	testCase,
} from "testurio";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { errorOf } from "../helpers/clean-end";
import { getFreePort } from "../helpers/free-port";
import { call, HOST, startBackend } from "../helpers/http-peers";
import { act, runCase, runCases, warningsOf } from "../helpers/run-case";

const G = { method: "GET", path: "/g" } as const;
const local = (port: number): Address => ({ host: HOST, port });

function createServer(name = "srv"): Server<HttpProtocol> {
	return new Server(name, { protocol: new HttpProtocol(), listenAddress: local(0) });
}

function createPair() {
	const server = createServer();
	const client = new Client("api", { protocol: new HttpProtocol(), targetAddress: () => server.address });
	return { server, client, components: [server, client] };
}

const byId = (id: string) => ({ matcher: (request: HttpRequest) => request.query?.id === id });
const idOf = (request: HttpRequest) => ({ code: 200, body: { id: request.query?.id } });

describe("all hooks of a request", () => {
	it("T-HOK-07: onRequest() and waitRequest() of one route both get it", async () => {
		const { server, client, components } = createPair();
		const seen: string[] = [];
		let body: unknown;
		const result = await runCase(components, (test) => {
			const mock = test.use(server);
			const api = test.use(client);
			mock.onRequest("g", G).assert(() => seen.push("observed"));
			api.request("g", G);
			mock.waitRequest("g", G).mockResponse(() => ({ code: 200, body: "mocked" }));
			api.onResponse("g").assert((res) => {
				body = res.body;
			});
		});
		expect(result.passed, result.error).toBe(true);
		expect(seen).toEqual(["observed"]);
		expect(body).toBe("mocked");
	});

	it("the mock of a test case comes before the one of init()", async () => {
		const { server, client, components } = createPair();
		const scenario = new TestScenario({ name: "s", components });
		scenario.init((test) => {
			test
				.use(server)
				.onRequest("g", G)
				.mockResponse(() => ({ code: 200, body: "common" }));
		});
		const bodies: unknown[] = [];
		const ask = (own?: string) =>
			testCase(own ?? "without a mock", (test) => {
				const api = test.use(client);
				api.request("g", G);
				if (own)
					test
						.use(server)
						.onRequest("g", G)
						.mockResponse(() => ({ code: 200, body: own }));
				api.onResponse("g").assert((res) => bodies.push(res.body));
			});
		const result = await scenario.run([ask("own"), ask()]);
		expect(result.passed, result.error).toBe(true);
		expect(bodies).toEqual(["own", "common"]);
	});

	it("a transform to null is checked by the assertion after it", async () => {
		const { server, client, components } = createPair();
		const result = await runCase(components, (test) => {
			const api = test.use(client);
			api.request("g", G);
			test
				.use(server)
				.onRequest("g", G)
				// The types refuse null, JavaScript does not
				.transform(() => JSON.parse("null"))
				.assert("is there", (value) => value !== null)
				.mockResponse(() => ({ code: 200 }));
			api.onResponse("g");
		});
		expect(result.error).toContain("is there");
	});
});

describe("parallel test cases on one server", () => {
	const mockOf =
		({ server, client }: ReturnType<typeof createPair>, id: string, options = {}) =>
		(test: Parameters<Parameters<typeof testCase>[1]>[0]) => {
			const api = test.use(client);
			test
				.use(server)
				.onRequest("a", { method: "GET", path: "/a", ...options })
				.mockResponse(() => ({ code: 200, body: id }));
			api.request("a", { method: "GET", path: "/a", query: `id=${id}` });
			api.onResponse("a").assert("own answer", (res) => res.body === id);
		};

	it("T-HOK-08: the same mock in two of them is an error of both", async () => {
		const pair = createPair();
		const result = await runCases(pair.components, { A: mockOf(pair, "A"), B: mockOf(pair, "B") });
		expect(result.testCases.map(({ passed }) => passed)).toEqual([false, false]);
		for (const name of ["A", "B"]) {
			const error = errorOf(result, name);
			expect(error).toContain('"A"');
			expect(error).toContain('"B"');
			expect(error).toContain('"a"');
			expect(error).not.toContain("own answer");
			expect(result.testCases.find((entry) => entry.name === name)?.failure?.code).toBe("ERR_OVERLAPPING_MOCK");
		}
	});

	it("T-HOK-09: matchers separate them, and so does the time", async () => {
		const pair = createPair();
		const { components } = pair;
		const parallel = await runCases(components, { A: mockOf(pair, "A", byId("A")), B: mockOf(pair, "B", byId("B")) });
		expect(parallel.passed, parallel.error).toBe(true);
		const scenario = new TestScenario({ name: "s", components });
		const sequential = await scenario.run([testCase("A", mockOf(pair, "A")), testCase("B", mockOf(pair, "B"))]);
		expect(sequential.passed, sequential.error).toBe(true);
	});

	it("T-HOK-11: a mock of a test case that has ended does not overlap", async () => {
		const pair = createPair();
		const scenario = new TestScenario({ name: "s", components: pair.components });
		// B registers its hooks when A is over, while C runs all the time
		const long = testCase("C", (test) => act(test, () => sleep(100)));
		const result = await scenario.run([testCase("A", mockOf(pair, "A")), testCase("B", mockOf(pair, "B"))], long);
		expect(result.passed, result.error).toBe(true);
	});
});

describe("which response belongs to which request", () => {
	/** Answers with the id of the query; id 1 is slow */
	const startEcho = () =>
		startBackend(async (req, res) => {
			const id = req.url?.split("id=")[1];
			if (id === "1") await sleep(60);
			res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id }));
		});
	const get = (id: number | string) => ({ ...G, query: `id=${id}` });
	const createClient = (port: number) =>
		new Client("api", { protocol: new HttpProtocol(), targetAddress: local(port) });
	const bodyId = (body: unknown) => (body as { id: string }).id;

	it("T-HTC-14: the hooks get them in the order of the requests, not of the answers", async () => {
		const client = createClient((await startEcho()).port);
		const ids: string[] = [];
		const result = await runCase([client], (test) => {
			const api = test.use(client);
			api.request("g", get(1));
			api.request("g", get(2));
			api.onResponse("g").assert((res) => ids.push(`first ${bodyId(res.body)}`));
			api.onResponse("g").assert((res) => ids.push(`second ${bodyId(res.body)}`));
		});
		expect(result.passed, result.error).toBe(true);
		expect(ids).toEqual(["first 1", "second 2"]);
	});

	it("T-HTC-15: a trace id chooses the request", async () => {
		const client = createClient((await startEcho()).port);
		const ids: string[] = [];
		const result = await runCase([client], (test) => {
			const api = test.use(client);
			api.request("g", get("a"), "a");
			api.request("g", get("b"), "b");
			api.onResponse("g", "b").assert((res) => ids.push(bodyId(res.body)));
			api.onResponse("g", "a").assert((res) => ids.push(bodyId(res.body)));
		});
		expect(result.passed, result.error).toBe(true);
		expect(ids).toEqual(["b", "a"]);
	});

	it("T-HTC-16: two hooks of one request, and pairs one after another", async () => {
		const client = createClient((await startEcho()).port);
		const ids: string[] = [];
		const result = await runCase([client], (test) => {
			const api = test.use(client);
			api.request("one", get(5));
			api.onResponse("one").assert((res) => ids.push(bodyId(res.body)));
			api.onResponse("one").assert((res) => ids.push(bodyId(res.body)));
			for (const id of [1, 2]) {
				api.request("g", get(id));
				api.onResponse("g").assert((res) => ids.push(bodyId(res.body)));
			}
			api.request("late", get(1));
			api
				.request("late", get(3))
				.onResponse()
				.assert((res) => ids.push(bodyId(res.body)));
		});
		expect(result.passed, result.error).toBe(true);
		expect(ids).toEqual(["5", "5", "1", "2", "3"]);
	});

	it("T-HTC-17: a loop of requests, each with its wait", async () => {
		const client = createClient((await startEcho()).port);
		const ids: string[] = [];
		const wanted = Array.from({ length: 20 }, (_, index) => `x${index}`);
		const result = await runCase([client], (test) => {
			const api = test.use(client);
			for (const id of wanted) {
				api.request("g", get(id));
				api.waitResponse("g").assert((res) => ids.push(bodyId(res.body)));
			}
		});
		expect(result.passed, result.error).toBe(true);
		expect(ids).toEqual(wanted);
	});

	it("T-HTC-18: a request without a hook fails the test when nobody answers", async () => {
		const port = await getFreePort();
		const client = createClient(port);
		const result = await runCase([client], (test) => test.use(client).request("g", G));
		expect(result.failure?.code).toBe("ERR_REQUEST_FAILED");
		expect(result.error).toContain(`${HOST}:${port}`);
	});

	it("T-HTC-20: the target may be a function that knows the port of a server", async () => {
		const server = createServer();
		const client = new Client("api", { protocol: new HttpProtocol(), targetAddress: async () => server.address });
		expect(() => server.address).toThrow(expect.objectContaining({ code: "ERR_NOT_STARTED" }));
		let port = 0;
		const result = await runCase([client, server], (test) => {
			test
				.use(server)
				.onRequest("g", G)
				.mockResponse(() => ({ code: 200 }));
			act(test, () => {
				port = server.address.port;
			});
			test
				.use(client)
				.request("g", G)
				.onResponse()
				.assert((res) => res.code === 200);
		});
		expect(result.passed, result.error).toBe(true);
		expect(port).toBeGreaterThan(0);
	});

	it("an address function that fails or returns nonsense stops the start", async () => {
		const failing = new Client("api", {
			protocol: new HttpProtocol(),
			targetAddress: () => {
				throw new Error("not known yet");
			},
		});
		await expect(failing.start()).rejects.toMatchObject({ code: "ERR_HANDLER_THREW" });
		const wrong = new Client("api", { protocol: new HttpProtocol(), targetAddress: () => ({ host: HOST, port: -1 }) });
		await expect(wrong.start()).rejects.toMatchObject({ code: "ERR_INVALID_OPTION" });
	});
});

describe("routes, schemas and answers of a mock", () => {
	it("T-HTS-06: path parameters are there in the matcher and in the handler, in every run", async () => {
		const { server, client, components } = createPair();
		const seen: unknown[] = [];
		const scenario = new TestScenario({ name: "s", components });
		const user = testCase("user", (test) => {
			const api = test.use(client);
			const matcher = (request: HttpRequest) => {
				seen.push(request.params?.id);
				return true;
			};
			test
				.use(server)
				.onRequest("user", { method: "GET", path: "/users/{id}", matcher })
				.mockResponse((request) => ({ code: 200, body: request.params?.id }));
			api.request("user", { method: "GET", path: "/users/42" });
			api.onResponse("user").assert((res) => seen.push(res.body));
		});
		for (let run = 0; run < 2; run++) {
			const result = await scenario.run(user);
			expect(result.passed, result.error).toBe(true);
		}
		expect(seen).toEqual(["42", "42", "42", "42"]);
	});

	const users = {
		getUser: {
			request: z.object({
				method: z.literal("GET"),
				path: z.literal("/users/{id}"),
				query: z.object({ page: z.number().optional(), tag: z.array(z.string()).optional() }).optional(),
				headers: z.object({ "X-Tenant": z.string() }).optional(),
			}),
			response: z.object({ code: z.literal(200), body: z.object({ id: z.string() }) }),
		},
		addUser: {
			request: z.object({ method: z.literal("POST"), path: z.literal("/users"), body: z.object({ name: z.string() }) }),
			response: z.object({ code: z.literal(201), body: z.object({ id: z.string() }) }),
		},
	};
	const createUsers = (validation?: { validateRequests?: boolean; validateResponses?: boolean }) => {
		const protocol = new HttpProtocol({ schema: users });
		return new Server("users", { protocol, listenAddress: local(0), validation });
	};

	it("T-HTS-07: the schema gives method and path, and describes query and headers", async () => {
		const server = createUsers();
		let status: number | undefined;
		const result = await runCase([server], (test) => {
			test
				.use(server)
				.onRequest("getUser")
				.validate()
				.mockResponse(() => ({ code: 200, body: { id: "7" } }));
			act(test, async () => {
				const path = "/users/7?page=2&tag=a";
				status = (await call({ port: server.address.port, path, headers: { "x-tenant": "t" } })).status;
			});
		});
		expect(result.passed, result.error).toBe(true);
		expect(status).toBe(200);
	});

	it("T-HTS-08: an invalid request and an invalid answer fail the test", async () => {
		const post = async (server: Server, body: unknown) => {
			const headers = { "content-type": "application/json" };
			const options = { port: server.getAddresses().listen?.port ?? 0, path: "/users", method: "POST", headers };
			return (await call({ ...options, body: JSON.stringify(body) })).status;
		};
		const run = async (body: unknown, answer: unknown, validation?: Parameters<typeof createUsers>[0]) => {
			const server = createUsers(validation);
			let status: number | undefined;
			const result = await runCase([server], (test) => {
				test
					.use(server)
					.onRequest("addUser")
					.mockResponse(() => answer as { code: 201; body: { id: string } });
				act(test, async () => {
					status = await post(server, body);
				});
			});
			return { status, code: result.failure?.code, error: result.error ?? "" };
		};
		const good = { code: 201, body: { id: "1" } };

		const request = await run({ name: 5 }, good);
		expect(request).toMatchObject({ status: 500, code: "ERR_VALIDATION" });
		expect(request.error).toMatch(/request "addUser"[\s\S]*body\.name/);
		const answer = await run({ name: "x" }, { code: 201, body: {} });
		expect(answer).toMatchObject({ status: 500, code: "ERR_VALIDATION" });
		expect(answer.error).toMatch(/response "addUser"[\s\S]*body\.id/);
		expect(await run({ name: 5 }, good, { validateRequests: false })).toEqual({
			status: 201,
			code: undefined,
			error: "",
		});
	});

	describe("a path template in a schema", () => {
		const request = z.object({
			method: z.literal("GET"),
			path: z.literal("/users/{id}"),
			query: z.object({ page: z.number() }).optional(),
			headers: z.object({ "X-Tenant": z.string() }),
		});
		const schema = { getUser: { request, response: z.object({ code: z.number(), body: z.unknown() }) } };
		const good = { method: "GET", path: "/users/7", headers: { "X-Tenant": "t" } } as const;

		const run = async (data: object, validation?: { validateRequests: boolean }) => {
			const protocol = new HttpProtocol({ schema });
			const server = new Server("users", { protocol, listenAddress: local(0) });
			const client = new Client("api", { protocol, targetAddress: () => server.address, validation });
			const seen: unknown[] = [];
			const result = await runCase([server, client], (test) => {
				test
					.use(server)
					.onRequest("getUser")
					.assert(({ path, params }) => seen.push(path, params.id))
					.mockResponse(() => ({ code: 200, body: null }));
				test.use(client).request("getUser", data as typeof good);
				test.use(client).onResponse("getUser");
			});
			return { seen, code: result.failure?.code, error: result.error ?? "" };
		};

		it("a real path fits on both sides", async () => {
			expect(await run(good)).toEqual({ seen: ["/users/7", "7"], code: undefined, error: "" });
		});

		it.each([
			["another path", { path: "/orders/7" }, "path"],
			["a longer path", { path: "/users/7/posts" }, "path"],
			["a path without the parameter", { path: "/users/" }, "path"],
			["another method", { method: "POST" }, "method"],
			["a wrong query", { query: { page: "x" } }, "query.page"],
			["a missing header", { headers: {} }, "headers.X-Tenant"],
		])("%s is refused by the client", async (_, change, field) => {
			const { seen, code, error } = await run({ ...good, ...change });
			expect({ seen, code }).toEqual({ seen: [], code: "ERR_VALIDATION" });
			expect(error).toMatch(/request "getUser" of Client "api"/);
			expect(error).toContain(`${field}: `);
		});

		it("the server checks the other fields of a request whose path fits", async () => {
			const { seen, code, error } = await run({ ...good, headers: {} }, { validateRequests: false });
			expect({ seen, code }).toEqual({ seen: [], code: "ERR_VALIDATION" });
			expect(error).toMatch(/request "getUser" of Server "users"[\s\S]*headers\.X-Tenant: /);
		});

		it("validate() leaves the request as it came, also for the backend of a proxy", async () => {
			const { port, seen: forwarded } = await startBackend();
			const protocol = new HttpProtocol({ schema });
			const proxy = new Server("users", { protocol, listenAddress: local(0), targetAddress: local(port) });
			const seen: unknown[] = [];
			const result = await runCase([proxy], (test) => {
				test
					.use(proxy)
					.onRequest("getUser")
					.validate()
					.assert(({ path, params, query }) => seen.push(path, params, query))
					.proxy((data) => ({ ...data, headers: { ...data.headers, "x-a": "1" } }));
				const headers = { "x-tenant": "t" };
				act(test, () => call({ port: proxy.address.port, path: "/users/7?page=2", headers }));
			});
			expect(seen).toEqual(["/users/7", { id: "7" }, { page: 2 }]);
			expect(forwarded.map(({ url }) => url)).toEqual(["/users/7?page=2"]);
			expect(result.failure?.code, result.error).toBeUndefined();
		});
	});

	it("T-HTS-12: bodies that look like a message of testurio stay as they are", async () => {
		const { server, client, components } = createPair();
		const bodies: unknown[] = [];
		const result = await runCase(components, (test) => {
			const api = test.use(client);
			test
				.use(server)
				.onRequest("g", { method: "POST", path: "/g" })
				.assert((request) => bodies.push(request.body))
				.mockResponse(() => ({ code: 200, body: { type: "response", payload: 2 } }));
			api.request("g", { method: "POST", path: "/g", body: { type: "x", payload: 1 } });
			api.onResponse("g").assert((res) => bodies.push(res.body));
		});
		expect(result.passed, result.error).toBe(true);
		expect(bodies).toEqual([
			{ type: "x", payload: 1 },
			{ type: "response", payload: 2 },
		]);
	});

	it("T-HTS-13: two mocks for one route", async () => {
		const run = async (first: object, second: object) => {
			const { server, client, components } = createPair();
			const ids: unknown[] = [];
			const result = await runCase(components, (test) => {
				const api = test.use(client);
				const mock = test.use(server);
				mock.onRequest("g", { ...G, ...first }).mockResponse((request) => ({ ...idOf(request), code: 201 }));
				mock.onRequest("g", { ...G, ...second }).mockResponse((request) => ({ ...idOf(request), code: 202 }));
				for (const id of ["1", "2"]) {
					api.request("g", { ...G, query: `id=${id}` });
					api.onResponse("g").assert((res) => ids.push(res.code));
				}
			});
			expect(result.passed, result.error).toBe(true);
			return { ids, warnings: result.warnings };
		};
		const same = await run({}, {});
		expect(same.ids).toEqual([201, 201]);
		const unreachable = same.warnings.find(({ code }) => code === "WARN_UNREACHABLE_MOCK");
		expect(unreachable?.message).toMatch(/in step 2 can never answer, step 1/);

		const separate = await run(byId("1"), byId("2"));
		expect(separate).toEqual({ ids: [201, 202], warnings: [] });
	});

	it("T-HTS-13: one mock with different answers", async () => {
		const { server, client, components } = createPair();
		const codes: number[] = [];
		const result = await runCase(components, (test) => {
			let count = 0;
			const api = test.use(client);
			test
				.use(server)
				.onRequest("g", G)
				.mockResponse(() => ({ code: count++ === 0 ? 500 : 200 }));
			for (let run = 0; run < 2; run++) {
				api.request("g", G);
				api.onResponse("g").assert((res) => codes.push(res.code));
			}
		});
		expect(result.warnings).toEqual([]);
		expect(codes).toEqual([500, 200]);
	});

	it("T-HTS-14: a request that no hook wants gets 404 and a warning", async () => {
		const server = createServer();
		const bodies: string[] = [];
		const result = await runCase([server], (test) => {
			test
				.use(server)
				.onRequest("other", { method: "GET", path: "/something/else" })
				.mockResponse(() => ({ code: 200 }));
			test
				.use(server)
				.onRequest("getType", { method: "GET", path: "/type" })
				.mockResponse(() => ({ code: 200 }));
			act(test, async () => {
				const { port } = server.address;
				await call({ port, path: "/type" });
				await call({ port, path: "/something/else" });
				for (const request of [{ path: "/typo" }, { path: "/typo" }, { path: "/type", method: "DELETE" }]) {
					const { status, body } = await call({ port, ...request });
					bodies.push(`${status} ${body}`);
				}
				bodies.push(`${(await call({ port, path: "/%E0%A4%A" })).status}`);
			});
		});
		expect(result.passed, result.error).toBe(true);
		expect(bodies).toEqual([...Array(3).fill('404 {"error":"Not Found"}'), "400"]);
		const [typo, method, broken] = result.warnings.map(({ message }) => message);
		expect(warningsOf(result)).toEqual(Array(3).fill("WARN_UNEXPECTED_MESSAGE"));
		expect(typo).toMatch(/2 unexpected requests "GET \/typo", answered with 404/);
		expect(typo).toContain('onRequest("getType") for GET /type');
		expect(method).toMatch(/"DELETE \/type"[\s\S]*for GET \/type/);
		expect(broken).toContain("answered with 400");
	});

	it("a hook that drops the request closes the connection", async () => {
		const server = createServer();
		let failure: unknown;
		const result = await runCase([server], (test) => {
			test.use(server).onRequest("g", G).drop();
			act(test, async () => {
				failure = await call({ port: server.address.port, path: "/g" }).catch((error: unknown) => error);
			});
		});
		expect(failure).toMatchObject({ code: "ECONNRESET" });
		expect(result).toMatchObject({ passed: true, warnings: [] });
	});

	it("T-HTS-17: a client that leaves ends the delay of its mock", async () => {
		const server = createServer();
		const controller = new AbortController();
		const { signal } = controller;
		const startTime = performance.now();
		const result = await runCase([server], (test) => {
			test
				.use(server)
				.onRequest("g", G)
				.delay(5000)
				.mockResponse(() => ({ code: 200 }));
			act(test, async () => {
				setTimeout(() => controller.abort(), 50);
				await fetch(`http://${HOST}:${server.address.port}/g`, { signal }).catch(() => {});
			});
		});
		expect(result.passed, result.error).toBe(true);
		expect(performance.now() - startTime).toBeLessThan(900);
	});

	it("T-HTS-18: a wait shows the assertion that failed when the request arrived", async () => {
		const { server, client, components } = createPair();
		let code = 0;
		const result = await runCase(components, (test) => {
			const api = test.use(client);
			api.request("g", G);
			api.onResponse("g").assert((res) => {
				code = res.code;
			});
			test
				.use(server)
				.waitRequest("g", G)
				.assert("has a body", (request) => request.body !== undefined)
				.mockResponse(() => ({ code: 200 }));
		});
		expect(code).toBe(500);
		expect(result.failure).toMatchObject({ code: "ERR_ASSERTION", step: 3 });
		expect(result.error).toContain("has a body");
		expect(result.error).not.toMatch(/No hook found|Strict ordering/);
	});

	it("T-HTS-19: an answer that cannot be sent is a 500 and an error of the test", async () => {
		const circular: Record<string, unknown> = {};
		circular.self = circular;
		const run = async (answer: () => unknown) => {
			const server = createServer();
			let response: Awaited<ReturnType<typeof call>> | undefined;
			const result = await runCase([server], (test) => {
				test
					.use(server)
					.onRequest("g", G)
					.mockResponse(answer as () => { code: number });
				act(test, async () => {
					response = await call({ port: server.address.port, path: "/g" });
				});
			});
			expect(response).toMatchObject({ status: 500, complete: true });
			return { code: result.failure?.code, error: result.error ?? "" };
		};
		for (const [answer, text] of [
			[undefined, "returned undefined, expected an object"],
			[{ code: 999 }, "returned code 999, expected a whole number from 100 to 599"],
			[{ code: "x" }, 'returned code "x"'],
			[{ code: 200, body: circular }, "returned body"],
			[{ code: 200, headers: { "x-a": circular } }, "returned headers.x-a"],
		] as const) {
			const { code, error } = await run(() => answer);
			expect(code).toBe("ERR_INVALID_ANSWER");
			expect(error).toContain('mockResponse() of "g"');
			expect(error).toContain(text);
		}
		const thrown = await run(async () => {
			await sleep(10);
			throw new Error("no luck");
		});
		expect(thrown).toMatchObject({ code: "ERR_HANDLER_THREW" });
		expect(thrown.error).toContain("no luck");
	});
});

describe("answers that a protocol regards as failures", () => {
	/** Answers every request with a failed status, as gRPC does */
	class StrictProtocol extends BaseSyncProtocol<Record<string, { request: object; response: { status: number } }>> {
		readonly type = "strict";
		async createServer(): Promise<never> {
			throw new Error("only a client is needed");
		}
		async createClient(): Promise<ISyncClientAdapter> {
			const answer = { ok: false, response: { status: 5 }, reason: "not found", code: 5 };
			return { request: async <_, TRes>() => answer as TRes, close: async () => {} };
		}
	}
	const run = async (declare: (api: ReturnType<Client<StrictProtocol>["createStepBuilder"]>) => void) => {
		const client = new Client("api", { protocol: new StrictProtocol(), targetAddress: local(1) });
		return runCase([client], (test) => {
			const api = test.use(client);
			api.request("get", {});
			declare(api);
		});
	};

	it("a hook with a handler gets the response", async () => {
		const result = await run((api) =>
			api.onResponse("get").assert((response) => (response as { status: number }).status === 5)
		);
		expect(result.passed, result.error).toBe(true);
	});

	it("without a handler, and without a hook, the test fails", async () => {
		for (const declare of [
			(api: Parameters<Parameters<typeof run>[0]>[0]) => {
				api.onResponse("get");
			},
			() => {},
		]) {
			const result = await run(declare);
			expect(result.failure?.code).toBe("ERR_REQUEST_FAILED");
			expect(result.error).toContain(`request "get" to ${HOST}:1 failed: not found`);
		}
	});
});
