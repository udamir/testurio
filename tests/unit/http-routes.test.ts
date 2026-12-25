/**
 * Routes of HTTP hooks: path templates, their parameters, and the matchers of hooks.
 */

import { inspect } from "node:util";
import { HttpProtocol, type HttpRequest, type MessageMatcher, Server, TestScenario, testCase } from "testurio";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { compilePath, requestType } from "../../packages/core/src/protocols/http/routes";
import { call, HOST, startServer } from "../helpers/http-peers";

type RouteMatcher = MessageMatcher<HttpRequest> & { messageTypes?: string[]; typePrefix?: string };

function matcherOf(method: string, path: string): RouteMatcher {
	const matcher = new HttpProtocol().createMessageTypeMatcher("op", { method, path });
	if (typeof matcher === "string") throw new Error("Expected a matcher");
	return matcher;
}

describe("path templates", () => {
	it.each([
		["/users/{id}", "/users/42", { id: "42" }],
		["/users/{id}", "/users/a%2Fb%20c", { id: "a/b c" }],
		["/users/{id}/x", "/users/1/y", undefined],
		["/п/{id}", "/%D0%BF/1", { id: "1" }],
		["/files/{name}.json", "/files/a.json", { name: "a" }],
		["/files/{name}.json", "/files/aXjson", undefined],
		["/v1:run/{id}", "/v1:run/7", { id: "7" }],
		["/a/{user-id}", "/a/7", { "user-id": "7" }],
		["/users/{id}", "/USERS/1", undefined],
		["/users/{id}", "/users/1/", undefined],
		["/a/{id}", "/a/%zz", { id: "%zz" }],
		["/a/*", "/a/b", undefined],
		["/a/{x}/b/{y}", "/a/1/b/2", { x: "1", y: "2" }],
		["/", "/", {}],
		["/users/", "/users", undefined],
	])("T-HTS-04: %s on %s", (template, path, params) => {
		expect(compilePath(template)(path)).toEqual(params);
	});

	it("T-HTS-04: the method may be in lower case, the query is not part of the path", () => {
		const request: HttpRequest = { method: "GET", path: "/users/42", query: { id: "1" } };
		expect(matcherOf("get", "/users/{id}")("", request)).toBe(true);
		expect(request.params).toEqual({ id: "42" });
		expect(matcherOf("POST", "/users/{id}")("", request)).toBe(false);
	});

	it.each([
		["/café", "/caf%C3%A9"],
		["/caf%C3%A9", "/caf%C3%A9"],
		["/caf%c3%a9", "/caf%C3%A9"],
		["/caf%C3%A9/{id}", "/caf%C3%A9/1"],
		["/a b", "/a%20b"],
		["/a(b", "/a(b"],
		["/a(b", "/a%28b"],
	])("T-HTS-05, T-USE-51: route %s takes %s", (route, path) => {
		expect(matcherOf("GET", route)("", { method: "GET", path })).toBe(true);
	});

	it("T-HTS-05: a slash inside a parameter is decoded, but it is no slash of the path", () => {
		const request: HttpRequest = { method: "GET", path: "/u/a%2Fb" };
		expect(matcherOf("GET", "/u/{id}")("", request)).toBe(true);
		expect(request.params).toEqual({ id: "a/b" });
		expect(matcherOf("GET", "/u/{x}/{y}")("", request)).toBe(false);
		expect(matcherOf("GET", "/u/a/b")("", request)).toBe(false);
	});

	it("T-HTS-05: no route takes a path with a broken encoding, the server answers 400", async () => {
		const path = "/u/%E0%A4%A";
		expect(matcherOf("GET", "/u/{id}")("", { method: "GET", path })).toBe(false);
		expect(matcherOf("GET", path)("", { method: "GET", path })).toBe(false);

		const server = await startServer(() => ({ kind: "unhandled" }));
		expect(await call({ port: server.port, path })).toMatchObject({ status: 400 });
		expect(await call({ port: server.port, path: "/u/1" })).toMatchObject({ status: 404 });
	});

	it("two hooks that name a parameter differently both get it", () => {
		const request: HttpRequest = { method: "GET", path: "/u/1" };
		matcherOf("GET", "/u/{id}")("", request);
		matcherOf("GET", "/u/{name}")("", request);
		expect(request.params).toEqual({ id: "1", name: "1" });
	});
});

describe("wrong routes", () => {
	it.each([
		["GET", "a", "must start with /"],
		["GET", "", "must start with /"],
		["GET", "/a/{id", "brace"],
		["GET", "/a}", "brace"],
		["GET", "/{id}/{id}", "{id} is there twice"],
		["GET", "/a/{}", "no name"],
		["GET", "/{a}{b}", "text between"],
		["", "/a", "method"],
		["GE T", "/a", "method"],
	])('T-USE-51: "%s %s"', (method, path, reason) => {
		const create = () => new HttpProtocol().createMessageTypeMatcher("op", { method, path });
		const details = { operation: "op", method, path, reason: expect.stringMatching(new RegExp(reason, "i")) };
		expect(create).toThrow(expect.objectContaining({ code: "ERR_INVALID_ROUTE", details }));
		expect(create).toThrow("invalid route");
	});
});

describe("routes and hooks", () => {
	it("takes method and path from the literals of the schema when the hook has none", () => {
		const request = z.object({ method: z.literal("GET"), path: z.literal("/users/{id}") });
		const protocol = new HttpProtocol({ schema: { getUser: { request }, search: { request: z.unknown() } } });
		const matcher = protocol.createMessageTypeMatcher("getUser");
		if (typeof matcher === "string") throw new Error("Expected a matcher");
		expect(matcher("", { method: "GET", path: "/users/1" })).toBe(true);
		expect(protocol.createMessageTypeMatcher("search")).toBe("search");
		expect(protocol.createMessageTypeMatcher("GET /a")).toBe("GET /a");
	});

	it("T-HTS-15: a path without parameters is found by the type of the request, not by a regular expression", () => {
		const matcher = matcherOf("GET", "/café");
		expect(matcher.messageTypes).toEqual([requestType({ method: "GET", path: "/caf%C3%A9" })]);
		expect(matcherOf("GET", "/a/{id}").messageTypes).toBeUndefined();
	});

	it.each([
		["/users/{id}", "/users/42", "GET /users/"],
		["/{id}", "/42", "GET /"],
		["/files/v-{name}.json", "/files/v-1.json", "GET /files/"],
		["/a/{x}/b/{y}", "/a/1/b/2", "GET /a/"],
		["/café/{id}", "/caf%c3%a9/1", "GET /caf%C3%A9/"],
		["/a b/{id}", "/a%20b/x%2Fy", "GET /a%20b/"],
	])("T-HTS-15: %s is found by the segments before its first parameter", (template, path, prefix) => {
		const request: HttpRequest = { method: "GET", path };
		const matcher = matcherOf("get", template);
		expect(matcher("", request)).toBe(true);
		expect(matcher.typePrefix).toBe(prefix);
		expect(requestType(request).startsWith(prefix)).toBe(true);
	});

	it("T-HTS-15: 100 scenarios leave nothing on their protocol object", async () => {
		const protocol = new HttpProtocol();
		const state = () => inspect(protocol, { depth: 10, showHidden: true });
		const before = state();
		for (let run = 0; run < 100; run++) {
			const server = new Server("mock", { protocol, listenAddress: { host: HOST, port: 0 } });
			const test = testCase("three routes", (test) => {
				for (const path of ["/a", "/b/{id}", "/c/{x}/{y}"]) {
					test
						.use(server)
						.onRequest(path, { method: "GET", path })
						.mockResponse(() => ({ code: 200 }));
				}
			});
			await new TestScenario({ name: `run ${run}`, components: [server] }).run(test);
			expect(server.getAllHooks()).toEqual([]);
		}
		expect(state()).toBe(before);
	});
});
