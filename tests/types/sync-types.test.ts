/**
 * Types of Client and Server. `pnpm typecheck` is the test, the bodies only have to run.
 */

import { GrpcUnaryProtocol } from "@testurio/protocol-grpc";
import { type Address, Client, HttpProtocol, Server } from "testurio";
import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";

const address: Address = { host: "localhost", port: 1 };
const context = { phase: "test", registerStep: () => {} };
const G = { method: "GET", path: "/g" } as const;

interface Job {
	getJob: {
		request: { method: "GET"; path: "/job" };
		response: { code: 202; body: { state: "pending" } } | { code: 200; body: { state: "done"; result: string } };
	};
}

describe("retry()", () => {
	it("T-HTC-19: a type guard takes the responses out that are asked for again", () => {
		type JobResponse = Job["getJob"]["response"];
		type Pending = Extract<JobResponse, { code: 202 }>;
		const client = new Client("api", { protocol: new HttpProtocol<Job>(), targetAddress: address });
		const api = client.createStepBuilder(context);
		const request = { method: "GET", path: "/job" } as const;

		api
			.request("getJob", request)
			.retry((response): response is Pending => response.code === 202, { timeout: 100 })
			.onResponse()
			.assert((response) => response.body.result === "ok");

		const again = (response: JobResponse): boolean => response.code === 202;
		api
			.request("getJob", request)
			.retry(again)
			.onResponse()
			// @ts-expect-error a predicate without a guard says nothing about the type
			.assert((response) => response.body.result === "ok");
	});
});

describe("query", () => {
	it("a client writes a text or an object, a server hook gets an object of texts", () => {
		const client = new Client("api", { protocol: new HttpProtocol(), targetAddress: address });
		const api = client.createStepBuilder(context);
		api.request("text", { ...G, query: "page=1" });
		api.request("object", { ...G, query: { page: 1, tag: ["a", "b"] } });

		const server = new Server("s", { protocol: new HttpProtocol(), listenAddress: address });
		const hook = server.createStepBuilder(context).onRequest("g", G);
		// @ts-expect-error a name can come more than once
		hook.assert((request) => request.query?.tag.startsWith("a"));
	});
});

describe("onRequest()", () => {
	it("T-TYP-03: HTTP needs method and path, unless there is a schema", () => {
		const request = z.object({ method: z.literal("GET"), path: z.literal("/g") });
		const schema = { g: { request, response: z.object({ code: z.literal(200) }) } };
		const withSchema = new Server("s", { protocol: new HttpProtocol({ schema }), listenAddress: address });
		withSchema.createStepBuilder(context).onRequest("g");
		withSchema.createStepBuilder(context).onRequest("g", { matcher: ({ path }) => path === "/g" });

		const loose = new Server("s", { protocol: new HttpProtocol(), listenAddress: address });
		loose.createStepBuilder(context).onRequest("g", G);
		loose.createStepBuilder(context).waitRequest("g", { ...G, matcher: ({ query }) => query?.id === "1" });
		const typed = new Server("s", { protocol: new HttpProtocol<Job>(), listenAddress: address });
		expect(() => {
			// @ts-expect-error no request could match it
			loose.createStepBuilder(context).onRequest("getUser");
		}).toThrow();
		expect(() => {
			// @ts-expect-error the types are not there at runtime
			typed.createStepBuilder(context).waitRequest("getJob");
		}).toThrow();
		expect(() => {
			// @ts-expect-error the method is missing
			typed.createStepBuilder(context).onRequest("getJob", { path: "/job" });
		}).toThrow();

		const grpc = new GrpcUnaryProtocol({ protoPath: "service.proto", serviceName: "test.Service" });
		new Server("s", { protocol: grpc, listenAddress: address }).createStepBuilder(context).onRequest("GetUser");
	});
});

describe("targetAddress", () => {
	it("T-TYP-09: is an address or a function that returns one", () => {
		const protocol = new HttpProtocol();
		new Client("a", { protocol, targetAddress: address });
		new Client("a", { protocol, targetAddress: () => address });
		new Client("a", { protocol, targetAddress: async () => address });
		new Server("a", { protocol, listenAddress: address, targetAddress: async () => address });
		// @ts-expect-error a text is no address
		expect(() => new Client("a", { protocol, targetAddress: "localhost:1" })).toThrow();
	});
});

const response = z.object({ code: z.literal(200) });
const G_USER = { method: "GET", path: "/users/1" } as const;

describe("path templates of a schema", () => {
	const schema = {
		getUser: { request: z.object({ method: z.literal("GET"), path: z.literal("/users/{id}") }), response },
		getPost: {
			request: z.looseObject({
				method: z.literal("GET"),
				path: z.literal("/users/{id}/posts/{postId}"),
				headers: z.object({ "x-tenant": z.string() }),
			}),
			response,
		},
		getUsers: { request: z.object({ method: z.literal("GET"), path: z.literal("/users") }), response },
		search: {
			request: z.object({
				method: z.literal("GET"),
				path: z.literal("/find/{text}"),
				params: z.object({ text: z.enum(["a", "b"]) }).optional(),
			}),
			response,
		},
		generated: {
			request: z.object({ method: z.literal("GET"), path: Object.assign(z.string(), { value: "/pets/{id}" }) }),
			response,
		},
		anything: { response },
	};
	const protocol = new HttpProtocol({ schema });

	it("a client writes a path that fits, as with a service type", () => {
		const api = new Client("api", { protocol, targetAddress: address }).createStepBuilder(context);
		api.request("getUser", G_USER);
		api.request("getUser", () => ({ method: "GET" as const, path: `/users/${1 + 1}` as const }));
		api.request("getPost", { method: "GET", path: "/users/1/posts/2", headers: { "x-tenant": "t" }, more: 1 });
		api.request("getUsers", { method: "GET", path: "/users" });
		api.request("generated", { method: "GET", path: "/pets/1" });
		api.request("anything", { method: "GET", path: "/a" });
		// @ts-expect-error the path does not fit
		api.request("getUser", { method: "GET", path: "/orders/1" });
		// @ts-expect-error a path without a template stays a literal
		api.request("getUsers", { method: "GET", path: "/users/1" });
		// @ts-expect-error the other fields are checked as well
		api.request("getUser", { method: "POST", path: "/users/1" });
		// @ts-expect-error a schema that allows more fields keeps those that it knows
		api.request("getPost", { method: "GET", path: "/users/1/posts/2" });
	});

	it("a server hook gets the path parameters", () => {
		const mock = new Server("s", { protocol, listenAddress: address }).createStepBuilder(context);
		mock.onRequest("getUser").assert(({ path, params }) => {
			expectTypeOf(path).toEqualTypeOf<`/users/${string}`>();
			expectTypeOf(params.id).toEqualTypeOf<string>();
			return true;
		});
		mock.onRequest("getPost", { matcher: ({ path, headers }) => path === headers["x-tenant"] });
		mock.onRequest("search").assert(({ params }) => {
			expectTypeOf(params).toEqualTypeOf<{ text: "a" | "b" } | undefined>();
			return true;
		});
		// @ts-expect-error its path has no parameters
		mock.onRequest("getUsers").assert(({ params }) => params !== undefined);
	});
});

describe("timeout of a request", () => {
	interface Own {
		wait: { request: { method: "GET"; path: "/wait"; timeout: "short" | "long" }; response: { code: 200 } };
		either: {
			request: { method: "GET"; path: "/a" } | { method: "POST"; path: "/a"; body: string };
			response: { code: 200 };
		};
	}
	const request = z.object({ method: z.literal("GET"), path: z.literal("/users/{id}") });

	it("is an option of every client request", () => {
		const loose = new Client("api", { protocol: new HttpProtocol(), targetAddress: address });
		loose.createStepBuilder(context).request("any", { ...G, timeout: 100 });
		const typed = new Client("api", { protocol: new HttpProtocol<Job & Own>(), targetAddress: address });
		const api = typed.createStepBuilder(context);
		api.request("getJob", { method: "GET", path: "/job", timeout: 100 });
		api.request("getJob", () => ({ method: "GET" as const, path: "/job" as const, timeout: 100 }));
		api.request("either", { method: "POST", path: "/a", body: "b", timeout: 100 });
		// @ts-expect-error not a number
		api.request("getJob", { method: "GET", path: "/job", timeout: "100" });
		// @ts-expect-error unknown fields stay unknown
		api.request("getJob", { method: "GET", path: "/job", timeOut: 100 });

		const protocol = new HttpProtocol({ schema: { getUser: { request, response } } });
		const bySchema = new Client("api", { protocol, targetAddress: address }).createStepBuilder(context);
		bySchema.request("getUser", { ...G_USER, timeout: 100 });
	});

	it("does not replace a field of the service with this name", () => {
		const client = new Client("api", { protocol: new HttpProtocol<Own>(), targetAddress: address });
		const api = client.createStepBuilder(context);
		api.request("wait", { method: "GET", path: "/wait", timeout: "long" });
		// @ts-expect-error the service wants a text
		api.request("wait", { method: "GET", path: "/wait", timeout: 100 });
		// @ts-expect-error the service needs it
		api.request("wait", { method: "GET", path: "/wait" });
	});

	it("is no field of the request in a server hook", () => {
		const server = new Server("s", { protocol: new HttpProtocol<Job>(), listenAddress: address });
		const hook = server.createStepBuilder(context).onRequest("getJob", { method: "GET", path: "/job" });
		// @ts-expect-error only the client knows it
		hook.assert((received) => received.timeout === undefined);
	});
});
