/**
 * Types of Client and Server. `pnpm typecheck` is the test, the bodies only have to run.
 */

import { GrpcUnaryProtocol } from "@testurio/protocol-grpc";
import { type Address, Client, HttpProtocol, Server } from "testurio";
import { describe, expect, it } from "vitest";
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
