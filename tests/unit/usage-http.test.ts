/**
 * Mistakes in the steps of Client and Server over HTTP, found where they are written.
 */

import { Client, HttpProtocol, Server, TesturioError } from "testurio";
import { TestCaseBuilder } from "testurio/internal";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { call as callUntyped } from "../helpers/all-components";
import { call, HOST, startBackend } from "../helpers/http-peers";
import { act, runCase } from "../helpers/run-case";

const G = { method: "GET", path: "/g" } as const;
const address = { host: HOST, port: 1 };

function thrownBy(run: () => unknown): TesturioError {
	try {
		run();
	} catch (error) {
		if (error instanceof TesturioError) return error;
		throw error;
	}
	throw new Error("Nothing was thrown");
}

const createClient = (port = 1) =>
	new Client("api", { protocol: new HttpProtocol(), targetAddress: { host: HOST, port } });
const createServer = () => new Server("srv", { protocol: new HttpProtocol(), listenAddress: { host: HOST, port: 0 } });

describe("T-USE-49: request()", () => {
	const requests = () => createClient().createStepBuilder(new TestCaseBuilder(new Map()));

	it.each([
		["no name", [], "messageType"],
		["no data", ["g"], "data"],
		["no method", ["g", { path: "/g" }], "data.method"],
		["a method that is no word", ["g", { method: "GTE X", path: "/g" }], "data.method"],
		["no path", ["g", { method: "GET" }], "data.path"],
		["a path without /", ["g", { method: "GET", path: "users" }], "data.path"],
		["a query of objects", ["g", { ...G, query: { a: { b: 1 } } }], "data.query.a"],
		["a query that is a number", ["g", { ...G, query: 5 }], "data.query"],
		["a header that is an object", ["g", { ...G, headers: { "x-a": {} } }], "data.headers.x-a"],
		["a header with a line break", ["g", { ...G, headers: { "x-a": "a\nb" } }], "data.headers.x-a"],
	])("refuses %s", (_, args, argument) => {
		const error = thrownBy(() => callUntyped(requests(), "request", ...args));
		expect(error.code).toBe("ERR_INVALID_ARGUMENT");
		expect(error.message).toContain(`request() of Client "api": argument "${argument}" must be`);
	});

	it("does not show a secret of a wrong header", () => {
		const headers = { authorization: { token: "top-secret" } };
		const error = thrownBy(() => callUntyped(requests(), "request", "g", { ...G, headers }));
		expect(JSON.stringify([error.message, error.details])).not.toContain("top-secret");
	});

	it("awaits a factory, and reports one that fails or returns nothing", async () => {
		const { port, seen } = await startBackend();
		const run = (factory: () => unknown) => {
			const client = createClient(port);
			return runCase([client], (test) => {
				test
					.use(client)
					.request("g", factory as () => typeof G)
					.onResponse();
			});
		};
		const good = await run(async () => ({ ...G, query: { id: [1, 2], q: "a b", no: undefined } }));
		expect(good.passed, good.error).toBe(true);
		expect(seen.map(({ url }) => url)).toEqual(["/g?id=1&id=2&q=a+b"]);
		const thrown = await run(() => {
			throw new Error("no id yet");
		});
		expect(thrown.failure?.code).toBe("ERR_HANDLER_THREW");
		expect(thrown.error).toContain("no id yet");
		expect((await run(() => undefined)).failure?.code).toBe("ERR_INVALID_ARGUMENT");
		expect(seen).toHaveLength(1);
	});
});

describe("hooks of a Server", () => {
	it("T-USE-50: an operation without a route is unknown", () => {
		const hooks = createServer().createStepBuilder(new TestCaseBuilder(new Map()));
		const error = thrownBy(() => callUntyped(hooks, "onRequest", "getUser"));
		expect(error.code).toBe("ERR_UNKNOWN_OPERATION");
		expect(error.message).toContain('onRequest("getUser", { method: "GET", path: "/..." })');

		const operation = (path: string) => ({
			request: z.object({ method: z.literal("GET"), path: z.literal(path) }),
			response: z.object({ code: z.number() }),
		});
		const schema = { addOrder: operation("/a"), getUsers: operation("/users"), getUser: operation("/user") };
		const server = new Server("srv", { protocol: new HttpProtocol({ schema }), listenAddress: address });
		const typo = thrownBy(() =>
			callUntyped(server.createStepBuilder(new TestCaseBuilder(new Map())), "onRequest", "getUsr")
		);
		expect(typo.code).toBe("ERR_UNKNOWN_OPERATION");
		expect(typo.message).toContain("Known operations: getUser, getUsers, addOrder");
	});

	it("reports a wrong route and wrong options at the call", () => {
		const hooks = createServer().createStepBuilder(new TestCaseBuilder(new Map()));
		const route = thrownBy(() => hooks.onRequest("g", { method: "GET", path: "/a/{id" }));
		expect(route.code).toBe("ERR_INVALID_ROUTE");
		expect(route.message).toContain('Server "srv"');
		for (const options of [5, { ...G, matcher: "x" }]) {
			expect(thrownBy(() => callUntyped(hooks, "onRequest", "g", options)).code).toBe("ERR_INVALID_ARGUMENT");
		}
	});

	it("T-USE-52: proxy() and onResponse() need a target", () => {
		const hooks = createServer().createStepBuilder(new TestCaseBuilder(new Map()));
		for (const run of [() => hooks.onRequest("g", G).proxy(), () => hooks.onResponse("g", G)]) {
			const error = thrownBy(run);
			expect(error.code).toBe("ERR_INVALID_ARGUMENT");
			expect(error.message).toContain("needs targetAddress");
		}
	});

	it("T-USE-52: an async mock is awaited", async () => {
		const server = createServer();
		let status: number | undefined;
		const result = await runCase([server], (test) => {
			test
				.use(server)
				.onRequest("g", G)
				.mockResponse(async () => ({ code: await Promise.resolve(203) }));
			act(test, async () => {
				status = (await call({ port: server.address.port, path: "/g" })).status;
			});
		});
		expect(result.passed, result.error).toBe(true);
		expect(status).toBe(203);
	});
});

describe("T-USE-53: a response without its request", () => {
	it.each([
		["no request at all", [], "g", undefined, "none"],
		["a trace id that no request has", [["g", "a"]], "g", "b", 'request("g") with trace id "a"'],
		["a typo in the name", [["getUser"], ["getUsers"]], "getUsr", undefined, 'request("getUser"), request("getUsers")'],
	] as const)("%s", (_, requests, name, traceId, declared) => {
		for (const method of ["onResponse", "waitResponse"] as const) {
			const api = createClient().createStepBuilder(new TestCaseBuilder(new Map()));
			for (const [operation, id] of requests) api.request(operation, G, id);
			const error = thrownBy(() => api[method](name, traceId));
			expect(error.code).toBe("ERR_RESPONSE_WITHOUT_REQUEST");
			expect(error.message).toContain(
				`${method}("${name}"${traceId ? `, "${traceId}"` : ""}) has no request before it`
			);
			expect(error.message).toContain(`Requests declared so far: ${declared}.`);
		}
	});

	it("fails the test case before anything is sent, also for a request that comes later", async () => {
		const { port, seen } = await startBackend();
		const client = createClient(port);
		const result = await runCase([client], (test) => {
			test.use(client).onResponse("g");
			test.use(client).request("g", G);
		});
		expect(result.failure?.code).toBe("ERR_RESPONSE_WITHOUT_REQUEST");
		expect(seen).toEqual([]);
	});

	it("knows the requests of another use() of the same client, but not of another client", () => {
		const context = new TestCaseBuilder(new Map());
		const client = createClient();
		client.createStepBuilder(context).request("g", G);
		expect(() => client.createStepBuilder(context).onResponse("g")).not.toThrow();
		expect(() => createClient().createStepBuilder(context).onResponse("g")).toThrow("has no request before it");
	});
});
