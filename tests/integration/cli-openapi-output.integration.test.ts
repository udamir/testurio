/**
 * Files generated from OpenAPI documents: they compile and accept exactly what the document describes.
 */

import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Client, HttpProtocol, type TestResult, TestScenario, testCase } from "testurio";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { compile, loadSchemas, OutputDirectory } from "../helpers/cli-output";
import { getFreePort } from "../helpers/free-port";

const FIXTURES = path.resolve(__dirname, "../fixtures/cli");
const output = new OutputDirectory("cli-openapi-output");

describe("OpenAPI output", () => {
	beforeAll(() => output.create());
	afterAll(() => output.remove());

	describe("status codes", () => {
		let file: string;
		let read: Awaited<ReturnType<typeof loadSchemas>>;

		beforeAll(async () => {
			file = await output.generate(path.join(FIXTURES, "responses.yaml"), "responses.ts");
			read = await loadSchemas(file);
		});

		it("T-CLI-01 accepts for default and ranges the codes that they stand for", () => {
			expect(compile([file])).toEqual([]);
			const problem = { message: "no" };

			const onlyDefault = read("operations", "onlyDefault", "response");
			expect(onlyDefault.safeParse({ code: 503, body: problem }).success).toBe(true);
			expect(onlyDefault.safeParse({ code: 503, body: {} }).success).toBe(false);

			const ranges = read("operations", "ranges", "response");
			expect(ranges.safeParse({ code: 201, body: { id: "1" } }).success).toBe(true);
			expect(ranges.safeParse({ code: 404, body: problem }).success).toBe(true);
			expect(ranges.safeParse({ code: 404, body: { id: "1" } }).success).toBe(false);
			expect(ranges.safeParse({ code: 500, body: problem }).success).toBe(false);

			const mixed = read("operations", "mixed", "response");
			expect(mixed.safeParse({ code: 200, body: { id: "1" } }).success).toBe(true);
			expect(mixed.safeParse({ code: 200, body: "text of the range" }).success).toBe(false);
			expect(mixed.safeParse({ code: 200, body: problem }).success).toBe(false);
			expect(mixed.safeParse({ code: 202, body: "accepted" }).success).toBe(true);
			expect(mixed.safeParse({ code: 202, body: problem }).success).toBe(false);
			expect(mixed.safeParse({ code: 500, body: problem }).success).toBe(true);
		});

		it("T-CLI-03 gives every status its own body, also through $ref", () => {
			const response = read("operations", "getUser", "response");
			expect(response.safeParse({ code: 200, body: { id: "1" } }).success).toBe(true);
			expect(response.safeParse({ code: 404, body: { message: "no" } }).success).toBe(true);
			expect(response.safeParse({ code: 404, body: { text: "no" } }).success).toBe(false);
			expect(response.safeParse({ code: 422, body: { fields: ["id"] } }).success).toBe(true);
			expect(response.safeParse({ code: 422, body: { fields: "id" } }).success).toBe(false);
			expect(response.safeParse({ code: 500 }).success).toBe(true);
			expect(response.safeParse({ code: 500, body: { message: "no" } }).success).toBe(false);

			// Parameters of the path item belong to the operation too
			const request = read("operations", "getUser", "request");
			const message = { method: "GET", path: "/users/1" };
			expect(request.safeParse({ ...message, headers: { "X-Tenant": "a" } }).success).toBe(true);
			expect(request.safeParse({ ...message, headers: {} }).success).toBe(false);
		});

		it.each([
			{ body: '{"message":"no"}', passed: true },
			{ body: '{"text":"no"}', passed: false },
		])("T-CLI-03 validates the body of a 404 response: $body", async ({ body, passed }) => {
			const schema = z.object({ request: z.custom<z.ZodType>(), response: z.custom<z.ZodType>() });
			const operations = {
				getUser: schema.parse({
					request: read("operations", "getUser", "request"),
					response: read("operations", "getUser", "response"),
				}),
			};
			const server = createServer((_request, response) => {
				response.writeHead(404, { "content-type": "application/json" }).end(body);
			});
			await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
			const { port }: AddressInfo = z
				.object({ address: z.string(), family: z.string(), port: z.number() })
				.parse(server.address());
			const client = new Client("api", {
				protocol: new HttpProtocol({ schema: operations }),
				targetAddress: { host: "127.0.0.1", port },
			});
			const result = await new TestScenario({ name: "404", components: [client] }).run(
				testCase("404 body", (test) => {
					const api = test.use(client);
					api.request("getUser", { method: "GET", path: "/users/1" });
					api.onResponse("getUser").assert("is a 404", (response) => {
						const { code } = z.object({ code: z.number() }).parse(response);
						return code === 404;
					});
				})
			);
			await new Promise((resolve) => server.close(resolve));
			expect(result.passed).toBe(passed);
		});
	});

	describe("operation ids", () => {
		it("T-CLI-02 T-CLI-16 keeps the ids as keys and gives each operation its own constants", async () => {
			const file = await output.generate(path.join(FIXTURES, "operation-ids.yaml"), "operation-ids.ts");
			const usage = await output.write(
				"operation-ids.usage.ts",
				`import { Client, HttpProtocol, testCase } from "testurio";
import { operations } from "./operation-ids";
const client = new Client("api", { protocol: new HttpProtocol({ schema: operations }), targetAddress: { host: "h", port: 1 } });
testCase("typed", (test) => {
	const api = test.use(client);
	api.request("get-user", { method: "GET", path: "/users/1", headers: { "X-Trace": "1" } });
	api.onResponse("get-user").assert((response) => response.body.length > 0);
	api.request("get.user", { method: "GET", path: "/dot" });
	api.request("class", { method: "GET", path: "/class" });
	api.request("a b", { method: "GET", path: "/space" });
	api.request("1st", { method: "POST", path: "/first", body: "x" });
});
export type Keys = keyof typeof operations;
export const keys: Record<Keys, true> = {
	"get-user": true, "get.user": true, get_user: true, "1st": true, class: true, "a b": true, "???": true,
};
`
			);
			const wrong = await output.write(
				"operation-ids.wrong.ts",
				`import { Client, HttpProtocol, testCase } from "testurio";
import { operations } from "./operation-ids";
const client = new Client("api", { protocol: new HttpProtocol({ schema: operations }), targetAddress: { host: "h", port: 1 } });
testCase("wrong", (test) => {
	test.use(client).request("get-user", { method: "PUT", path: "/users/1" });
});
`
			);
			expect(compile([file, usage])).toEqual([]);
			expect(compile([wrong])).toEqual([expect.stringContaining("operation-ids.wrong.ts:5")]);

			const read = await loadSchemas(file);
			const bodyOf = (id: string, body: unknown) =>
				read("operations", id, "response").safeParse({ code: 200, body }).success;
			expect([bodyOf("get-user", "a"), bodyOf("get-user", 1)]).toEqual([true, false]);
			expect([bodyOf("get.user", 1), bodyOf("get.user", "a")]).toEqual([true, false]);
			expect([bodyOf("get_user", true), bodyOf("get_user", 1)]).toEqual([true, false]);
			expect(
				read("operations", "get-user", "request").safeParse({ method: "GET", path: "/users/1", headers: {} }).success
			).toBe(false);
		});

		it("T-CLI-16 refuses two operations with one id and names both", async () => {
			const input = await output.write(
				"duplicate.yaml",
				`openapi: 3.0.3
info: { title: T, version: "1" }
paths:
  /a-b: { get: { responses: { "200": { description: ok } } } }
  /a/b: { get: { responses: { "200": { description: ok } } } }
`
			);
			await expect(output.generate(input, "duplicate.ts")).rejects.toMatchObject({
				code: "CLI_NAME_CONFLICT",
				message: expect.stringMatching(
					/"getAB" is generated twice in .*duplicate\.yaml: from GET \/a-b and from GET \/a\/b/
				),
				details: { name: "getAB", first: "GET /a-b", second: "GET /a/b" },
			});
		});
	});

	it("T-CLI-09 types recursive schemas and checks them at every depth", async () => {
		const file = await output.generate(path.join(FIXTURES, "recursive.yaml"), "recursive.ts");
		const usage = await output.write(
			"recursive.usage.ts",
			`import type { z } from "zod";
import type { operations } from "./recursive";
type Tree = z.infer<(typeof operations)["saveTree"]["request"]>["body"];
export const tree: Tree = { id: "1", Node: "x", children: [{ id: "2", children: [{ id: "3" }] }] };
type Category = Extract<z.infer<(typeof operations)["getCategory"]["response"]>, { code: 200 }>["body"];
export const category: Category = { title: "a", parent: { title: "b", parent: { title: "c" } } };
`
		);
		const wrong = await output.write(
			"recursive.wrong.ts",
			`import type { z } from "zod";
import type { operations } from "./recursive";
type Tree = z.infer<(typeof operations)["saveTree"]["request"]>["body"];
export const tree: Tree = { id: "1", children: [{ id: "2", children: [{ id: 3 }] }] };
type Category = Extract<z.infer<(typeof operations)["getCategory"]["response"]>, { code: 200 }>["body"];
export const category: Category = { title: "a", parent: { title: "b", parent: { title: 3 } } };
`
		);
		expect(compile([file, usage])).toEqual([]);
		expect(compile([wrong])).toEqual([
			expect.stringContaining("recursive.wrong.ts:4"),
			expect.stringContaining("recursive.wrong.ts:6"),
		]);
		expect(await readFile(file, "utf-8")).not.toContain("z.unknown()");

		const read = await loadSchemas(file);
		const tree = read("operations", "saveTree", "request");
		const send = (body: unknown) => tree.safeParse({ method: "POST", path: "/tree", body }).success;
		expect(send({ id: "1", Node: "x", children: [{ id: "2", children: [{ id: "3" }] }] })).toBe(true);
		expect(send({ id: "1", children: [{ id: "2", children: [{ id: 3 }] }] })).toBe(false);
		expect(send({ id: "1", Node: 5 })).toBe(false);

		const trees = read("operations", "saveTree", "response");
		expect(
			trees.safeParse({ code: 404, body: [{ name: "a", manager: { name: "b", manager: { name: 1 } } }] }).success
		).toBe(false);
		const category = read("operations", "getCategory", "response");
		expect(category.safeParse({ code: 200, body: { title: "a", parent: { title: "b", parent: {} } } }).success).toBe(
			false
		);
	});

	it.each([
		{ component: "TreeOutput", first: "component Tree", second: "component TreeOutput" },
		{ component: "RegExp", first: "the global RegExp", second: "component RegExp" },
	])("T-CLI-09 T-CLI-16 refuses a component $component that the file cannot declare", async ({
		component,
		first,
		second,
	}) => {
		const input = await output.write(
			`component-${component}.yaml`,
			`openapi: 3.0.3
info: { title: T, version: "1" }
paths:
  /tree:
    get:
      operationId: getTree
      responses:
        "200": { description: ok, content: { application/json: { schema: { $ref: "#/components/schemas/Tree" } } } }
components:
  schemas:
    Tree:
      type: object
      properties: { child: { $ref: "#/components/schemas/Tree" }, code: { type: string, pattern: "^a$" } }
    ${component}: { type: object, properties: { id: { type: string } } }
`
		);
		await expect(output.generate(input, `component-${component}.ts`)).rejects.toMatchObject({
			code: "CLI_NAME_CONFLICT",
			details: { name: component, first, second },
		});
	});

	it("T-CLI-09 T-USE-80 follows schemas that refer to each other in two files", async () => {
		const file = await output.generate(path.join(FIXTURES, "circular/api.yaml"), "circular.ts");
		expect(compile([file])).toEqual([]);
		const response = (await loadSchemas(file))("operations", "getA", "response");
		expect(response.safeParse({ code: 200, body: { b: { name: "x", a: { b: { name: "y" } } } } }).success).toBe(true);
		expect(response.safeParse({ code: 200, body: { b: { name: "x", a: { b: { name: 1 } } } } }).success).toBe(false);
	}, 10_000);

	it.each([
		["itself", `Self: { $ref: "#/components/schemas/Self" }`],
		["a circle", `Self: { $ref: "#/components/schemas/Two" }, Two: { $ref: "#/components/schemas/Self" }`],
	])(
		"T-USE-80 refuses a $ref that leads to %s",
		async (_name, schemas) => {
			const input = await output.write(
				"self.yaml",
				`openapi: 3.0.3
info: { title: T, version: "1" }
paths:
  /a: { get: { operationId: getA, responses: { "200": { description: ok, content: { application/json: { schema: { $ref: "#/components/schemas/Self" } } } } } } }
components: { schemas: { ${schemas} } }
`
			);
			await expect(output.generate(input, "self.ts")).rejects.toMatchObject({
				code: "CLI_PARSE",
				message: expect.stringMatching(/Failed to parse YAML at .*self\.yaml[\s\S]*#\/components\/schemas\/(Self|Two)/),
			});
		},
		10_000
	);

	it.each([
		["", (text: string) => text],
		// Orval writes the schemas of such a document in another way
		[
			" of a document with recursive schemas",
			(text: string) =>
				`${text}    Tree: { type: object, properties: { child: { $ref: "#/components/schemas/Tree" } } }\n`,
		],
	])("keeps a slash at the start and at the end of a pattern%s", async (name, change) => {
		const text = await readFile(path.join(FIXTURES, "slashes.yaml"), "utf-8");
		const input = await output.write(`slashes${name.length}.yaml`, change(text));
		const file = await output.generate(input, `slashes${name.length}.ts`);
		expect(compile([file])).toEqual([]);
		const read = await loadSchemas(file);
		const folder = (value: string) =>
			read("operations", "getFile", "request").safeParse({ method: "GET", path: "/files/1", query: { folder: value } })
				.success;
		expect([folder("/api/x"), folder("/apix"), folder("x/api/")]).toEqual([true, false, false]);
		const response = read("operations", "getFile", "response");
		const end = (body: string) => response.safeParse({ code: 200, body }).success;
		expect([end("/the/end"), end("the end")]).toEqual([true, false]);

		const accepts = (field: string, value: unknown) =>
			response.safeParse({ code: 500, body: { [field]: value } }).success;
		expect([accepts("only", "a/b"), accepts("only", "ab")]).toEqual([true, false]);
		expect([accepts("escaped", "a/"), accepts("escaped", "ab")]).toEqual([true, false]);
		expect([accepts("class", "/ab/"), accepts("class", "/ab"), accepts("class", "ab/")]).toEqual([true, false, false]);
		expect([accepts("backslash", "a\\/"), accepts("backslash", "a\\")]).toEqual([true, false]);
		expect([accepts("unicode", "/\u00e9/"), accepts("unicode", "\u00e9")]).toEqual([true, false]);
		expect([accepts("delimited", "abc"), accepts("delimited", "/abc/")]).toEqual([true, false]);
		const hostile = "'); globalThis.injected = 'pattern'; ('";
		expect([accepts("hostile", `/${hostile}/`), accepts("hostile", hostile)]).toEqual([true, false]);
		expect(Object.keys(globalThis)).not.toContain("injected");

		expect([accepts("pattern", "/a/"), accepts("pattern", "a")]).toEqual([true, false]);
		expect([accepts("default", "x/"), accepts("default", "x")]).toEqual([true, false]);
		expect(response.parse({ code: 500, body: {} })).toMatchObject({
			body: { default: "x/", data: { pattern: "/data/" } },
		});
	});

	it("gives a server the route of a path with parameters", async () => {
		const file = await output.generate(path.join(FIXTURES, "routes.yaml"), "routes.ts");
		const usage = await output.write(
			"routes.usage.ts",
			`import { Client, HttpProtocol, Server, TestScenario, testCase } from "testurio";
import type { z } from "zod";
import { operations } from "./routes";
type Path = z.infer<(typeof operations)["getUser"]["request"]>["path"];
export const path: Path = "/users/1";
export function run(port: number) {
	const address = { host: "127.0.0.1", port };
	const server = new Server("mock", { protocol: new HttpProtocol({ schema: operations }), listenAddress: address });
	const client = new Client("api", { protocol: new HttpProtocol({ schema: operations }), targetAddress: address });
	return new TestScenario({ name: "routes", components: [server, client] }).run(
		testCase("routes", (test) => {
			const mock = test.use(server);
			const api = test.use(client);
			mock.onRequest("getUser").mockResponse((request) => ({ code: 200, body: { id: "user " + request.path } }));
			mock.onRequest("getFile").mockResponse((request) => ({ code: 200, body: { id: "file " + request.path } }));
			mock.onRequest("getQuoted").mockResponse(() => ({ code: 200, body: { id: "quoted" } }));
			api.request("getUser", { method: "GET", path });
			api.onResponse("getUser").assert("user", (response) => response.body.id === "user /users/1");
			api.request("getFile", { method: "GET", path: "/users/1/files/a%20b.json" });
			api.onResponse("getFile").assert("file", (response) => response.body.id === "file /users/1/files/a%20b.json");
			api.request("getQuoted", { method: "GET", path: "/it's/1" });
			api.onResponse("getQuoted").assert("quoted", (response) => response.body.id === "quoted");
		})
	);
}
`
		);
		expect(compile([file, usage])).toEqual([]);

		const module: unknown = await import(/* @vite-ignore */ pathToFileURL(usage).href);
		const { run } = z.object({ run: z.custom<(port: number) => Promise<TestResult>>() }).parse(module);
		const result = await run(await getFreePort());
		expect(result.passed, result.testCases[0].error).toBe(true);

		const request = (await loadSchemas(file))("operations", "getUser", "request");
		expect(request.safeParse({ method: "GET", path: "/users/1" }).success).toBe(true);
		expect(request.safeParse({ method: "GET", path: 1 }).success).toBe(false);
	});

	it("T-CLI-02 writes hostile names and texts as data", async () => {
		const file = await output.generate(path.join(FIXTURES, "hostile.yaml"), "hostile.ts");
		expect(compile([file])).toEqual([]);

		const read = await loadSchemas(file);
		expect(Object.keys(globalThis)).not.toContain("injected");

		const id = "a'); globalThis.injected = 'id'; ('";
		const headers = { "x'); globalThis.injected = 'header'; ('": "1" };
		const request = { method: "GET", path: "/a'); globalThis.injected = 'path'; ('\\", headers };
		expect(read("operations", id, "request").safeParse(request).success).toBe(true);
		expect(read("operations", id, "request").safeParse({ ...request, path: "/a" }).success).toBe(false);
		expect(read("operations", id, "request").safeParse({ ...request, headers: {} }).success).toBe(false);

		const response = read("operations", id, "response");
		const key = "k'\"]: 1, [globalThis.injected = 'key']: [\"";
		for (const value of [
			"v'); globalThis.injected = 'enum'; ('",
			["`$", "{globalThis.injected = 1}`"].join(""),
			"zod.string()",
			"back\\slash",
		]) {
			expect(response.safeParse({ code: 200, body: { value, [key]: "x" } }).success).toBe(true);
		}
		expect(response.safeParse({ code: 200, body: { value: "z.string()", [key]: "x" } }).success).toBe(false);
		expect(response.safeParse({ code: 200, body: { value: "zod.string()", [key]: 1 } }).success).toBe(false);
		expect(read("operations", "__proto__", "response").safeParse({ code: 200, body: "x" }).success).toBe(true);
	});
});
