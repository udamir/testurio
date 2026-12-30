/**
 * T-17 to T-22: a value of the query is a number or a boolean in every hook of a server when the schema says so. A proxy
 * sends on the text that came, unless a hook has changed the value. The compiler reads this file as well.
 */

import { Client, HttpProtocol, type HttpRequest, Server } from "testurio";
import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import * as mini from "zod/mini";
import { z as z3 } from "zod/v3";
import { call, HOST, startBackend } from "../helpers/http-peers";
import { act, runCase } from "../helpers/run-case";

const local = (port = 0) => ({ host: HOST, port });
const FIND = { method: "GET", path: "/f" } as const;
const response = z.object({ code: z.literal(200) });
const OK = () => ({ code: 200 }) as const;

/** Sends a query to a mock whose schema has this query */
async function arrive(query: z.ZodType, text: string, validateRequests = true) {
	const request = z.object({ method: z.literal("GET"), path: z.literal("/f"), query });
	const protocol = new HttpProtocol({ schema: { find: { request, response } } });
	const mock = new Server("mock", { protocol, listenAddress: local(), validation: { validateRequests } });
	const seen: unknown[] = [];
	const result = await runCase([mock], (test) => {
		test
			.use(mock)
			.onRequest("find")
			.assert((message) => {
				seen.push(message.query);
			})
			.mockResponse(OK);
		act(test, () => call({ port: mock.address.port, path: `/f?${text}` }));
	});
	return { seen, code: result.failure?.code, error: result.error ?? "" };
}

const Page = z.object({ page: z.number() });
const pageSchema = {
	find: { request: z.object({ method: z.literal("GET"), path: z.literal("/f"), query: Page }), response },
};

describe("T-17: a number or a boolean of the schema is one in every hook", () => {
	it("T-17: matcher, assert, validate, transform and mock, on a route with a parameter", async () => {
		const request = z.object({ method: z.literal("GET"), path: z.literal("/f/{id}"), query: Page });
		const protocol = new HttpProtocol({ schema: { find: { request, response } } });
		const mock = new Server("mock", { protocol, listenAddress: local() });
		const api = new Client("api", { protocol, targetAddress: () => mock.address });
		const seen: unknown[] = [];
		const see = ({ query, params }: { query: { page: number }; params: { id: string } }) => {
			seen.push(query.page, params.id);
		};
		const result = await runCase([mock, api], (test) => {
			test.use(api).request("find", { method: "GET", path: "/f/a", query: { page: 1 } });
			test
				.use(mock)
				.waitRequest("find", {
					matcher: ({ query, params }) => {
						expectTypeOf(query.page).toEqualTypeOf<number>();
						seen.push(query.page, params.id);
						return query.page === 1;
					},
				})
				.assert(see)
				.validate()
				.assert(see)
				.validate(request.extend({ path: z.string() }))
				.transform((message) => ({ ...message, path: "/f/a" as const, params: { id: "a" } }))
				.assert(see)
				.mockResponse(({ query }) => {
					seen.push(query.page);
					return OK();
				});
			test.use(api).onResponse("find");
		});

		expect(result.error).toBeUndefined();
		expect(seen).toEqual([1, "a", 1, "a", 1, "a", 1, "a", 1]);
	});

	const forms = z.enum({ A: 1, B: 2 });
	const lazy: z.ZodType<number> = z.lazy(() => z.number());
	it.each<[string, z.ZodType, unknown]>([
		["optional()", z.number().optional(), 1],
		["nullable()", z.number().nullable(), 1],
		["default()", z.number().default(5), 1],
		["catch()", z.number().catch(5), 1],
		["readonly() and optional()", z.number().readonly().optional(), 1],
		["refine()", z.number().refine((value) => value > 0), 1],
		["transform()", z.number().transform(String), 1],
		["pipe()", z.number().pipe(z.number().max(4)), 1],
		["int()", z.int(), 1],
		["an id of a registry", z.number().meta({ id: "Page" }), 1],
		["lazy()", lazy, 1],
		["literal()", z.literal([1, 2]), 1],
		["enum() of numbers", forms, 1],
		["two forms of a number", z.union([z.number().max(3), z.number().min(7)]), 1],
		["a number or true", z.union([z.number(), z.boolean()]), 1],
		["a number or a fixed text", z.union([z.number(), z.literal("all")]), 1],
		["a number or a list of them", z.union([z.number(), z.array(z.number())]), 1],
		["custom()", z.custom<number>((value) => typeof value === "number"), 1],
		["a list", z.array(z.number()), 1],
		["an optional list", z.array(z.int()).optional(), 1],
		["string()", z.string(), "1"],
		["string() with a rule that fails", z.union([z.string().min(3), z.number()]), "1"],
		["a number or a text", z.union([z.number(), z.string()]), "1"],
		["a list of texts", z.array(z.string()), "1"],
		["coerce", z.coerce.number(), 1],
		["preprocess()", z.preprocess(Number, z.number()), "1"],
		["a codec that reads a text", z.codec(z.string(), z.number(), { decode: Number, encode: String }), "1"],
		["any()", z.any(), "1"],
		["enum() of texts", z.enum(["1", "2"]), "1"],
	])("T-17: %s", async (_, page, expected) => {
		const { seen } = await arrive(z.object({ page }), "page=1", false);
		expect(seen).toEqual([{ page: expected }]);
	});

	it.each<[string, z.ZodType, unknown]>([
		["boolean()", z.boolean(), true],
		["optional()", z.boolean().optional(), true],
		["nullable()", z.boolean().nullable(), true],
		["default()", z.boolean().default(false), true],
		["refine()", z.boolean().refine((value) => value), true],
		["literal()", z.literal(true), true],
		["a boolean or a number", z.union([z.boolean(), z.number()]), true],
		["a boolean or a fixed text", z.union([z.boolean(), z.literal("auto")]), true],
		["a list", z.array(z.boolean()), true],
		["string()", z.string(), "true"],
		["a boolean or a text", z.union([z.boolean(), z.string()]), "true"],
		["enum() of texts", z.enum(["true", "false"]), "true"],
		["stringbool()", z.stringbool(), "true"],
		["coerce", z.coerce.boolean(), "true"],
		["number()", z.number(), "true"],
	])("T-17: true, %s", async (_, flag, expected) => {
		const { seen } = await arrive(z.object({ flag }), "flag=true", false);
		expect(seen).toEqual([{ flag: expected }]);
	});

	it("T-17: false in every hook", async () => {
		const query = z.object({ all: z.boolean() });
		const schema = { find: { request: pageSchema.find.request.extend({ query }), response } };
		const protocol = new HttpProtocol({ schema });
		const mock = new Server("mock", { protocol, listenAddress: local() });
		const api = new Client("api", { protocol, targetAddress: () => mock.address });
		const seen: unknown[] = [];
		const result = await runCase([mock, api], (test) => {
			test.use(api).request("find", { ...FIND, query: { all: false } });
			test
				.use(mock)
				.onRequest("find", { matcher: (message) => message.query.all === false })
				.assert((message) => {
					expectTypeOf(message.query.all).toEqualTypeOf<boolean>();
					seen.push(message.query.all);
				})
				.validate()
				.mockResponse((message) => {
					seen.push(message.query.all);
					return OK();
				});
			test.use(api).onResponse("find");
		});
		expect(result.error).toBeUndefined();
		expect(seen).toEqual([false, false]);
	});

	it("T-17: a library without Standard JSON Schema", async () => {
		const query = mini.object({
			page: mini.number(),
			ids: mini.array(mini.number()),
			name: mini.string(),
			all: mini.optional(mini.boolean()),
		});
		const request = mini.object({ method: mini.literal("GET"), path: mini.literal("/f"), query });
		const protocol = new HttpProtocol({ schema: { find: { request, response } } });
		const mock = new Server("mock", { protocol, listenAddress: local() });
		const seen: unknown[] = [];
		const result = await runCase([mock], (test) => {
			test
				.use(mock)
				.onRequest("find", FIND)
				.assert((message) => {
					seen.push(message.query);
				})
				.validate()
				.mockResponse(OK);
			act(test, () => call({ port: mock.address.port, path: "/f?page=1&ids=2&name=3&all=true" }));
		});
		expect(result.error).toBeUndefined();
		expect(seen).toEqual([{ page: 1, ids: 2, name: "3", all: true }]);
	});
});

describe("T-18: what is no number, or is not described", () => {
	it("T-18: a request without a query gets none", async () => {
		const optional = z.object({ page: z.number().default(1), all: z.boolean().optional() });
		expect(await arrive(optional, "")).toMatchObject({ seen: [{}], error: "" });
	});

	it.each([
		"page=abc",
		"page=",
		"page=%20",
		"page=1e999",
		"page=NaN",
	])("T-18: %s stays a text and is refused", async (text) => {
		const query = Object.fromEntries(new URLSearchParams(text));
		expect(await arrive(Page, text, false)).toMatchObject({ seen: [query], code: undefined });

		const { seen, code, error } = await arrive(Page, text);
		expect({ seen, code }).toEqual({ seen: [], code: "ERR_VALIDATION" });
		expect(error).toContain("query.page: Invalid input: expected number, received string");
	});

	it.each(["1", "0", "yes", "TRUE", "", "%20true"])("T-18: all=%s is no boolean", async (text) => {
		const query = z.object({ all: z.boolean() });
		const all = decodeURIComponent(text);
		expect(await arrive(query, `all=${text}`, false)).toMatchObject({ seen: [{ all }], code: undefined });

		const { seen, code, error } = await arrive(query, `all=${text}`);
		expect({ seen, code }).toEqual({ seen: [], code: "ERR_VALIDATION" });
		expect(error).toContain("query.all: Invalid input: expected boolean, received string");
	});

	it("T-18: validate() fails for it too", async () => {
		const protocol = new HttpProtocol({ schema: pageSchema });
		const validation = { validateRequests: false };
		const mock = new Server("mock", { protocol, listenAddress: local(), validation });
		const result = await runCase([mock], (test) => {
			test.use(mock).onRequest("find").validate().mockResponse(OK);
			act(test, () => call({ port: mock.address.port, path: "/f?page=" }));
		});
		expect(result.failure?.code).toBe("ERR_VALIDATION");
		expect(result.error).toContain("query.page: Invalid input: expected number, received string");
	});

	it("T-18: a number that breaks a rule is a number, and the error names the rule", async () => {
		const query = z.object({ page: z.number().max(10) });
		expect((await arrive(query, "page=500", false)).seen).toEqual([{ page: 500 }]);
		expect((await arrive(query, "page=500")).error).toContain("query.page: Too big");
	});

	it("T-18: a text that looks like a number, and a name that the schema does not have", async () => {
		const query = z.object({ code: z.string(), page: z.number() });
		const { seen, error } = await arrive(query, "code=007&page=007&other=5");
		expect(error).toBe("");
		expect(seen).toEqual([{ code: "007", page: 7, other: "5" }]);
	});
});

it("T-19: a list of an own object is asked with everything that came", () => {
	const listOf = (type: string) => ({
		parse(value: unknown) {
			if (!Array.isArray(value) || value.length > 2 || value.some((item) => typeof item !== type))
				throw new Error("no");
			return value;
		},
	});
	const shape = {
		method: z.literal("GET"),
		path: z.literal("/f"),
		query: { shape: { n: listOf("number"), t: listOf("string") } },
	};
	const protocol = new HttpProtocol({ schema: { find: { request: { shape, parse: (value: unknown) => value } } } });
	const view = (query: Record<string, string | string[]>) =>
		protocol.requestForHooks("find", { method: "GET", path: "/f", query });
	expect(view({ n: ["1", "2"], t: ["1", "2"] })).toMatchObject({ query: { n: [1, 2], t: ["1", "2"] } });
	expect(view({ n: "1", t: "1" })).toMatchObject({ query: { n: 1, t: "1" } });
	expect(view({ n: ["1", "2", "3"], t: "a" })).toMatchObject({ query: { n: ["1", "2", "3"], t: "a" } });
});

describe("T-28: z.coerce.number()", () => {
	it("T-28: a number in every hook, on both sides of validate(), and no default is filled in", async () => {
		const query = z.object({ page: z.coerce.number().int(), first: z.coerce.number().default(1) });
		const schema = { find: { request: pageSchema.find.request.extend({ query }), response } };
		const protocol = new HttpProtocol({ schema });
		const mock = new Server("mock", { protocol, listenAddress: local() });
		const seen: unknown[] = [];
		const result = await runCase([mock], (test) => {
			test
				.use(mock)
				.onRequest("find", {
					matcher: (message) => {
						seen.push(message.query);
						return message.query.page === 2;
					},
				})
				.assert((message) => {
					seen.push(message.query);
				})
				.validate()
				.mockResponse((message) => {
					seen.push(message.query);
					return OK();
				});
			act(test, () => call({ port: mock.address.port, path: "/f?page=2" }));
		});
		expect(result.error).toBeUndefined();
		expect(seen).toEqual([{ page: 2 }, { page: 2 }, { page: 2 }]);
	});

	it.each([
		"1",
		"1.0",
		"007",
		"-1",
		"%201%20",
		"1e3",
		"0x10",
		"abc",
		"",
		"%20",
		"1e999",
		"Infinity",
		"NaN",
		"true",
		"false",
		"9007199254740993",
	])("T-28: page=%s is what z.number() gives", async (text) => {
		const { seen } = await arrive(Page, `page=${text}`, false);
		expect(seen).toHaveLength(1);
		expect((await arrive(z.object({ page: z.coerce.number() }), `page=${text}`, false)).seen).toEqual(seen);
	});

	it.each([
		["abc", "ERR_VALIDATION"],
		["1e999", "ERR_VALIDATION"],
		["", undefined],
		["true", undefined],
		["%20", undefined],
		["2", undefined],
	])("T-28: the check and validate() of page=%s: %s, as the schema itself says", async (text, code) => {
		const request = { method: z.literal("GET"), path: z.literal("/f") };
		for (const validateRequests of [true, false]) {
			const schema = {
				find: { request: z.object({ ...request, query: z.object({ page: z.coerce.number() }) }), response },
			};
			const protocol = new HttpProtocol({ schema });
			const mock = new Server("mock", { protocol, listenAddress: local(), validation: { validateRequests } });
			const seen: unknown[] = [];
			const result = await runCase([mock], (test) => {
				test
					.use(mock)
					.onRequest("find")
					.validate()
					.assert(({ query }) => {
						seen.push(query.page);
					})
					.mockResponse(OK);
				act(test, () => call({ port: mock.address.port, path: `/f?page=${text}` }));
			});
			expect(result.failure?.code).toBe(code);
			// The schema accepts some texts that are no number: the type says number, and the value is the text
			const value = text === "2" ? 2 : decodeURIComponent(text);
			expect(seen).toEqual(code ? [] : [value]);
		}
	});

	it("T-28: lists, also with an empty value, and zod 3", async () => {
		const query = z.object({ ids: z.array(z.coerce.number()) });
		expect(await arrive(query, "ids=1")).toMatchObject({ seen: [{ ids: 1 }], error: "" });
		expect(await arrive(query, "ids=1&ids=&ids=03")).toMatchObject({ seen: [{ ids: [1, "", 3] }], error: "" });
		expect(await arrive(query, "ids=1&ids=b")).toMatchObject({ seen: [], code: "ERR_VALIDATION" });

		const fields = { method: z3.literal("GET"), path: z3.literal("/f") };
		const classic = z3.object({ ...fields, query: z3.object({ page: z3.coerce.number(), all: z3.coerce.boolean() }) });
		const protocol = new HttpProtocol({ schema: { find: { request: classic, response } } });
		const view = (page: string) =>
			protocol.requestForHooks("find", { method: "GET", path: "/f", query: { page, all: "false" } });
		expect(view("2")).toMatchObject({ query: { page: 2, all: "false" } });
		expect(view("")).toMatchObject({ query: { page: "", all: "false" } });
	});

	it.each(["1.0", "007", "9007199254740993", ""])("T-28: a proxy sends page=%s on as it came", async (text) => {
		const backend = await startBackend();
		const query = z.object({ page: z.coerce.number(), ids: z.array(z.coerce.number()).optional() });
		const schema = { find: { request: pageSchema.find.request.extend({ query }), response } };
		const proxy = new Server("proxy", {
			protocol: new HttpProtocol({ schema }),
			listenAddress: local(),
			targetAddress: local(backend.port),
		});
		const path = `/f?page=${text}&ids=01&ids=2.0`;
		const result = await runCase([proxy], (test) => {
			test
				.use(proxy)
				.onRequest("find")
				.validate()
				.proxy((message) => ({
					...message,
					query: { ...message.query, ids: [5, ...[message.query.ids ?? []].flat()] },
				}));
			act(test, () => call({ port: proxy.address.port, path }));
		});
		expect(result.error).toBeUndefined();
		expect(backend.seen.map(({ url }) => url)).toEqual([`/f?page=${text}&ids=5&ids=01&ids=2.0`]);
	});
});

it("T-19: a list of numbers or booleans", async () => {
	const query = z.object({ ids: z.array(z.number()) });
	expect(await arrive(query, "ids=1")).toMatchObject({ seen: [{ ids: 1 }], error: "" });
	expect(await arrive(query, "ids=1&ids=2")).toMatchObject({ seen: [{ ids: [1, 2] }], error: "" });
	const mixed = await arrive(query, "ids=1&ids=b");
	expect(mixed).toMatchObject({ seen: [], code: "ERR_VALIDATION" });
	expect(mixed.error).toContain("query.ids.1: Invalid input: expected number, received string");
	expect((await arrive(query, "ids=1&ids=b", false)).seen).toEqual([{ ids: [1, "b"] }]);
	const flags = z.object({ on: z.array(z.boolean()) });
	expect(await arrive(flags, "on=true&on=false")).toMatchObject({ seen: [{ on: [true, false] }], error: "" });
});

it("T-20: without a schema, and with a schema that says nothing about its fields, a value stays a text", async () => {
	interface Api {
		find: { request: { method: "GET"; path: "/f"; query: { page: number; all: boolean } }; response: { code: 200 } };
	}
	const own = {
		find: {
			request: { parse: (data: unknown) => pageSchema.find.request.extend({ query: z.unknown() }).parse(data) },
			response,
		},
	};
	const typed = new Server("typed", { protocol: new HttpProtocol<Api>(), listenAddress: local() });
	const loose = new Server("loose", { protocol: new HttpProtocol(), listenAddress: local() });
	const parsed = new Server("parsed", { protocol: new HttpProtocol({ schema: own }), listenAddress: local() });
	const seen: unknown[] = [];
	const result = await runCase([typed, loose, parsed], (test) => {
		const see = ({ query }: { query?: unknown }) => {
			seen.push(query);
		};
		test.use(typed).onRequest("find", FIND).assert(see).mockResponse(OK);
		test.use(loose).onRequest("find", FIND).assert(see).mockResponse(OK);
		test.use(parsed).onRequest("find", FIND).assert(see).mockResponse(OK);
		for (const server of [typed, loose, parsed]) {
			act(test, () => call({ port: server.address.port, path: "/f?page=1&all=true" }));
		}
	});
	expect(result.error).toBeUndefined();
	const texts = { page: "1", all: "true" };
	expect(seen).toEqual([texts, texts, texts]);
});

describe("T-26: a schema that cannot be read", () => {
	const endless = (): z.ZodType => z.lazy(() => z.union([z.number(), z.array(endless())]));
	const wide = (): z.ZodType => z.lazy(() => wide().and(wide()));
	const fails = (): never => {
		throw new Error("no schema today");
	};
	/** Not of zod: `unwrap()` gives the schema itself */
	const itself = { parse: (value: unknown) => value, unwrap: (): unknown => itself };
	const failing = { parse: (value: unknown) => value, unwrap: fails };

	it.each([
		{ name: "a getter that always makes a new schema", field: endless() },
		{ name: "one that makes two of them", field: wide() },
		{ name: "a getter that throws", field: z.lazy(fails) },
	])("T-26: $name: its field stays a text, the others have their types", async ({ field }) => {
		const { seen, error } = await arrive(z.object({ a: field, page: z.number() }), "a=1&page=2", false);
		expect(error).toBe("");
		expect(seen).toEqual([{ a: "1", page: 2 }]);
	});

	it("T-26: the check accepts a value for the endless one", async () => {
		const { seen, error } = await arrive(z.object({ a: endless() }), "a=1&a=2");
		expect({ seen, error }).toEqual({ seen: [{ a: ["1", "2"] }], error: "" });
	});

	it("T-26: the check of a getter that throws fails the test case", async () => {
		const { seen, error } = await arrive(z.object({ a: z.lazy(fails) }), "a=1");
		expect(seen).toEqual([]);
		expect(error).toContain('Auto-validation failed: request "find"');
	});

	it.each([
		{ name: "unwrap() that gives the schema itself", query: itself },
		{ name: "unwrap() that throws", query: failing },
	])("T-26: a whole query with $name", async ({ query }) => {
		const fields = { method: z.literal("GET"), path: z.literal("/f") };
		const { parse } = z.object({ ...fields, query: z.unknown() });
		const schema = { find: { request: { shape: { ...fields, query }, parse }, response } };
		const mock = new Server("mock", { protocol: new HttpProtocol({ schema }), listenAddress: local() });
		const seen: unknown[] = [];
		const result = await runCase([mock], (test) => {
			test
				.use(mock)
				.onRequest("find")
				.assert((message) => {
					seen.push(message.query);
				})
				.mockResponse(OK);
			act(test, () => call({ port: mock.address.port, path: "/f?a=1" }));
		});
		expect({ seen, error: result.error }).toEqual({ seen: [{ a: "1" }], error: undefined });
	});
});

describe("T-27: an error while a request is prepared for the hooks", () => {
	const failing = () =>
		Object.assign(new HttpProtocol(), {
			requestForHooks: () => {
				throw new Error("cannot prepare it");
			},
		});

	it("T-27: a mock: the test case fails, and the client gets 500", async () => {
		const mock = new Server("mock", { protocol: failing(), listenAddress: local() });
		const codes: unknown[] = [];
		const result = await runCase([mock], (test) => {
			test.use(mock).onRequest("find", FIND).mockResponse(OK);
			act(test, async () => codes.push((await call({ port: mock.address.port, path: "/f?a=1" })).status));
		});
		expect(codes).toEqual([500]);
		expect(result.error).toContain("cannot prepare it");
	});

	it("T-27: a step that waits fails at once", async () => {
		const mock = new Server("mock", { protocol: failing(), listenAddress: local() });
		const result = await runCase([mock], (test) => {
			act(test, () => call({ port: mock.address.port, path: "/f?a=1" }));
			test.use(mock).waitRequest("find", FIND).timeout(20_000).mockResponse(OK);
		});
		expect(result.error).toContain("cannot prepare it");
	});

	it("T-27: a proxy whose hook only looks on", async () => {
		const backend = await startBackend((_, response) => response.end());
		const proxy = new Server("proxy", {
			protocol: failing(),
			listenAddress: local(),
			targetAddress: local(backend.port),
		});
		const result = await runCase([proxy], (test) => {
			test
				.use(proxy)
				.onRequest("find", FIND)
				.assert(() => true);
			act(test, () => call({ port: proxy.address.port, path: "/f?a=1" }));
		});
		expect(result.error).toContain("cannot prepare it");
	});
});

describe("T-21: a proxy", () => {
	const query = z.object({
		page: z.number(),
		ids: z.array(z.number()).optional(),
		name: z.string().optional(),
		all: z.boolean().optional(),
	});
	const schema = { find: { request: pageSchema.find.request.extend({ query }), response } };

	type Hook = ReturnType<ReturnType<Server<HttpProtocol<typeof schema>>["createStepBuilder"]>["onRequest"]>;
	async function pass(text: string, use: (hook: Hook) => unknown) {
		const backend = await startBackend();
		const protocol = new HttpProtocol({ schema });
		const proxy = new Server("proxy", { protocol, listenAddress: local(), targetAddress: local(backend.port) });
		const result = await runCase([proxy], (test) => {
			use(test.use(proxy).onRequest("find"));
			act(test, () => call({ port: proxy.address.port, path: `/f?${text}` }));
		});
		expect(result.error).toBeUndefined();
		return backend.seen.map(({ url }) => url);
	}

	it.each([
		"1.0",
		"007",
		"9007199254740993",
		"1e3",
		"0x10",
		"+5",
		"%31",
	])("T-21: page=%s is sent on as it came", async (text) => {
		const all = `page=${text}&ids=01&ids=2.0&name=a%2Fb&other=1.0&all=%74rue`;
		expect(await pass(all, (hook) => hook.assert(({ query }) => typeof query.page === "number"))).toEqual([
			`/f?${all}`,
		]);
		expect(await pass(all, (hook) => hook.validate().proxy((message) => ({ ...message })))).toEqual([`/f?${all}`]);
	});

	it("T-21: another value is changed, the numbers keep their texts", async () => {
		const change = (hook: Hook) => hook.proxy((message) => ({ ...message, query: { ...message.query, name: "b" } }));
		expect(await pass("page=1.0&ids=01&ids=2&name=a", change)).toEqual(["/f?page=1.0&ids=01&ids=2&name=b"]);
	});

	const IDS = "ids=9007199254740993&ids=9007199254740992";
	const BIG = "ids=9007199254740993&ids=2&ids=007";
	it.each<[string, string, (ids: number[]) => number[], string]>([
		["push", BIG, (ids) => [...ids, 3], `${BIG}&ids=3`],
		["push of a value that is there", BIG, (ids) => [...ids, 7], `${BIG}&ids=7`],
		["unshift", BIG, (ids) => [3, ...ids], `ids=3&${BIG}`],
		["removal of the first", BIG, (ids) => ids.slice(1), "ids=2&ids=007"],
		["removal of the last", BIG, (ids) => ids.slice(0, 2), "ids=9007199254740993&ids=2"],
		["removal of one between", BIG, ([first, , last]) => [first, last], "ids=9007199254740993&ids=007"],
		["reverse", BIG, (ids) => [...ids].reverse(), "ids=007&ids=2&ids=9007199254740993"],
		["sort", BIG, (ids) => [...ids].sort((a, b) => a - b), "ids=2&ids=007&ids=9007199254740993"],
		["a replaced item", BIG, ([first, , last]) => [first, 3, last], "ids=9007199254740993&ids=3&ids=007"],
		["all replaced", BIG, () => [4, 5], "ids=4&ids=5"],
		["empty", BIG, () => [], ""],
		["one item twice", "ids=1.0&ids=2.0", ([first]) => [first, first], "ids=1.0&ids=1"],
		// Equal values: as many as before keep their order
		["two ids that are rounded to one number, unshift", IDS, (ids) => [5, ...ids], `ids=5&${IDS}`],
		["two such ids, the first of three removed", `ids=3&${IDS}`, (ids) => ids.slice(1), IDS],
		["two such ids, turned around with another", `${IDS}&ids=3`, ([a, b, c]) => [c, a, b], `ids=3&${IDS}`],
		// Otherwise the one at the same place, then the first that is left
		["equal values and push", "ids=1.0&ids=01", (ids) => [...ids, 1], "ids=1.0&ids=01&ids=1"],
		["equal values, one replaced", "ids=1.0&ids=01", ([, last]) => [5, last], "ids=5&ids=01"],
		["equal values, moved", "ids=1.0&ids=2&ids=01", ([a, b, c]) => [b, a, c], "ids=2&ids=1.0&ids=01"],
		["equal values, the first removed", "ids=1.0&ids=01", ([, last]) => [last], "ids=1.0"],
	])("T-21: a list, %s", async (_, text, change, expected) => {
		const sent = (query: string) => ["page=1.0", query].filter(Boolean).join("&");
		const inPlace = (hook: Hook) =>
			hook.assert(({ query }) => {
				if (Array.isArray(query.ids)) query.ids.splice(0, query.ids.length, ...change([...query.ids]));
			});
		expect(await pass(sent(text), inPlace)).toEqual([`/f?${sent(expected)}`]);
		const copied = (hook: Hook) =>
			hook.proxy((message) => ({
				...message,
				query: { ...message.query, ids: change([message.query.ids ?? []].flat()) },
			}));
		expect(await pass(sent(text), copied)).toEqual([`/f?${sent(expected)}`]);
	});

	it("T-21: one value becomes a list, and a list one value", async () => {
		const toList = (hook: Hook) =>
			hook.proxy((message) => ({ ...message, query: { page: 1, ids: [3, ...[message.query.ids ?? []].flat()] } }));
		expect(await pass("page=1.0&ids=007", toList)).toEqual(["/f?page=1.0&ids=3&ids=007"]);
		const toValue = (hook: Hook) =>
			hook.proxy((message) => ({ ...message, query: { page: 1, ids: [message.query.ids ?? []].flat()[1] } }));
		expect(await pass("page=1.0&ids=3&ids=007", toValue)).toEqual(["/f?page=1.0&ids=007"]);
	});

	it("T-21: a long list that was turned around", async () => {
		const ids = Array.from({ length: 500 }, (_, i) => `ids=0${i}`);
		const reverse = (hook: Hook) =>
			hook.assert(({ query }) => {
				if (Array.isArray(query.ids)) query.ids.reverse();
			});
		expect(await pass(`page=1&${ids.join("&")}`, reverse)).toEqual([`/f?page=1&${[...ids].reverse().join("&")}`]);
	});

	it("T-21: a changed number is sent as the new value", async () => {
		const sent = "page=1.0&ids=01&ids=2.0";
		const assigned = (hook: Hook) =>
			hook.transform((message) => {
				message.query.page = 3;
				return message;
			});
		expect(await pass(sent, assigned)).toEqual(["/f?page=3&ids=01&ids=2.0"]);
		const written = (hook: Hook) =>
			hook.assert(({ query }) => {
				if (Array.isArray(query.ids)) query.ids.push(3);
			});
		expect(await pass(sent, written)).toEqual(["/f?page=1.0&ids=01&ids=2.0&ids=3"]);
		const turned = (hook: Hook) =>
			hook.proxy((message) => {
				message.query.all = !message.query.all;
				return message;
			});
		expect(await pass(`${sent}&all=true`, turned)).toEqual(["/f?page=1.0&ids=01&ids=2.0&all=false"]);
		const copied = (hook: Hook) => hook.proxy((message) => ({ ...message, query: { page: message.query.page + 1 } }));
		expect(await pass(sent, copied)).toEqual(["/f?page=2"]);
	});

	it("T-21: the hook of the response has the number in its matcher", async () => {
		const backend = await startBackend();
		const protocol = new HttpProtocol({ schema });
		const proxy = new Server("proxy", { protocol, listenAddress: local(), targetAddress: local(backend.port) });
		const codes: number[] = [];
		const result = await runCase([proxy], (test) => {
			test
				.use(proxy)
				.onResponse("find", { matcher: ({ query }) => query.page === 1 })
				.assert(({ code }) => {
					codes.push(code);
				});
			act(test, () => call({ port: proxy.address.port, path: "/f?page=1" }));
		});
		expect(result.error).toBeUndefined();
		expect(codes).toEqual([200]);
	});

	it("T-21: without a schema a value that a hook writes is sent, also when it is the same number", async () => {
		const backend = await startBackend();
		const protocol = new HttpProtocol();
		const proxy = new Server("proxy", { protocol, listenAddress: local(), targetAddress: local(backend.port) });
		const rewrite = (request: HttpRequest) => ({ ...request, query: { page: "7" } });
		const result = await runCase([proxy], (test) => {
			test.use(proxy).onRequest("find", FIND).proxy(rewrite);
			act(test, () => call({ port: proxy.address.port, path: "/f?page=007" }));
		});
		expect(result.error).toBeUndefined();
		expect(backend.seen.map(({ url }) => url)).toEqual(["/f?page=7"]);
	});
});

it("T-22: two operations of one route get what their own schema says", async () => {
	const asText = pageSchema.find.request.extend({ query: z.object({ page: z.string() }) });
	const schema = { number: pageSchema.find, text: { request: asText, response } };
	const mock = new Server("mock", { protocol: new HttpProtocol({ schema }), listenAddress: local() });
	const seen: unknown[] = [];
	const result = await runCase([mock], (test) => {
		test
			.use(mock)
			.onRequest("text")
			.assert(({ query }) => {
				seen.push(query);
			});
		test
			.use(mock)
			.onRequest("number")
			.assert(({ query }) => {
				seen.push(query);
			})
			.mockResponse(OK);
		act(test, () => call({ port: mock.address.port, path: "/f?page=1" }));
	});
	expect(result.error).toBeUndefined();
	expect(seen).toEqual([{ page: "1" }, { page: 1 }]);
});
