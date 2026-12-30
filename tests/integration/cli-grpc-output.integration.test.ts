/**
 * Files generated from .proto files: they compile and match what the gRPC runtime delivers.
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { GrpcUnaryProtocol } from "@testurio/protocol-grpc";
import { Client, Server, TestScenario, testCase } from "testurio";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { compile, loadSchemas, OutputDirectory } from "../helpers/cli-output";
import { getFreePort } from "../helpers/free-port";

const FIXTURES = path.resolve(__dirname, "../fixtures/cli");
const TEST_SERVICE = path.resolve(__dirname, "../proto/test-service.proto");
const output = new OutputDirectory("cli-grpc-output");

async function exportedConstants(file: string): Promise<string[]> {
	const content = await readFile(file, "utf-8");
	return [...content.matchAll(/^export const (\w+)/gm)].map((match) => match[1]);
}

describe("gRPC output", () => {
	beforeAll(() => output.create());
	afterAll(() => output.remove());

	it("T-CLI-04 declares each streaming message once", async () => {
		const service = await output.generate(TEST_SERVICE, "test-service.ts");
		const shared = await output.generate(path.join(FIXTURES, "shared-oneofs.proto"), "shared-oneofs.ts");
		expect(compile([service, shared])).toEqual([]);
		for (const file of [service, shared]) {
			const names = await exportedConstants(file);
			expect(new Set(names).size).toBe(names.length);
		}

		// Both methods of the service use StreamRequest, so they share its schemas
		expect(await exportedConstants(service)).toContain("pingClientMessageSchema");

		// ChatIn and FeedIn use equal names for different messages
		const read = await loadSchemas(shared);
		const chat = read("hubSchema", "Chat", "clientMessages", "data");
		const feed = read("hubSchema", "Feed", "clientMessages", "data");
		expect(chat.safeParse({ data: { text: "a" } }).success).toBe(true);
		expect(chat.safeParse({ data: { id: 1 } }).success).toBe(false);
		expect(feed.safeParse({ data: { id: 1 } }).success).toBe(true);
		expect(feed.safeParse({ data: { text: "a" } }).success).toBe(false);
	});

	it("T-CLI-05 types recursive messages and checks them at every depth", async () => {
		const file = await output.generate(path.join(FIXTURES, "recursive.proto"), "recursive.ts");
		const types = `import type { z } from "zod";
import type { folderSchema, leftSchema, nodeSchema } from "./recursive";
type Node = z.infer<typeof nodeSchema>;
type Left = z.infer<typeof leftSchema>;
type Folder = z.infer<typeof folderSchema>;
`;
		const usage = await output.write(
			"recursive.usage.ts",
			`${types}export const node: Node = { id: "1", children: [{ id: "2", children: [{ id: "3", children: [], parent: null }] }] };
export const left: Left = { name: "a", right: { size: 1, left: { name: "b" } } };
export const folder: Folder = { folders: { a: { folders: { b: { folders: {} } }, target: { folders: {}, url: "u" } } } };
export const id: string | undefined = node.children[0]?.children[0]?.id;
`
		);
		const wrong = await output.write(
			"recursive.wrong.ts",
			`${types}export const node: Node = { id: "1", children: [{ id: "2", children: [{ id: 3, children: [] }] }] };
export const left: Left = { name: "a", right: { size: 1, left: { name: 1 } } };
export const folder: Folder = { folders: { a: { folders: { b: { folders: 1 } } } } };
export const id: number = node.children[0].children[0].id;
`
		);
		expect(compile([file, usage])).toEqual([]);
		expect(compile([wrong])).toEqual(
			[6, 7, 8, 9].map((line) => expect.stringContaining(`recursive.wrong.ts:${line} `))
		);

		const read = await loadSchemas(file);
		const node = read("nodeSchema");
		expect(node.safeParse({ id: "1", children: [{ id: "2", children: [{ id: "3", children: [] }] }] }).success).toBe(
			true
		);
		expect(node.safeParse({ id: "1", children: [{ id: "2", children: [{ id: 3, children: [] }] }] }).success).toBe(
			false
		);
		expect(read("leftSchema").safeParse({ name: "a", right: { size: 1, left: { name: 1 } } }).success).toBe(false);
		const folder = read("folderSchema");
		expect(folder.safeParse({ folders: { a: { folders: { b: { folders: {}, url: "u" } } } } }).success).toBe(true);
		expect(folder.safeParse({ folders: { a: { folders: { b: { folders: {}, url: 1 } } } } }).success).toBe(false);
	});

	it("T-16 gives the types of recursive messages in requests and answers", async () => {
		const file = await output.generate(path.join(FIXTURES, "recursive.proto"), "recursive-service.ts");
		const usageOf = (lines: string) => `import { Client, Server, type TestCaseBuilder } from "testurio";
import { GrpcUnaryProtocol } from "@testurio/protocol-grpc";
import { treesSchema } from "./recursive-service";
const protocol = new GrpcUnaryProtocol({ protoPath: "a.proto", serviceName: "tree.Trees", schema: treesSchema });
const api = new Client("api", { protocol, targetAddress: { host: "localhost", port: 1 } });
const mock = new Server("mock", { protocol, listenAddress: { host: "localhost", port: 1 } });
export const uses = (test: TestCaseBuilder) => {
	const [client, server] = [test.use(api), test.use(mock)];
${lines}
	return [client, server];
};
`;
		const right = await output.write(
			"recursive-service.right.ts",
			usageOf(`	client.request("GetNode", { payload: { id: "1", children: [{ id: "2", children: [{ id: "3", children: [] }] }] } });
	client.onResponse("GetNode").assert(({ payload }) => payload?.children[0]?.children[0]?.parent?.id.length === 1);
	server.onRequest("GetLeft").mockResponse(({ payload }) => ({ payload: { size: 1, left: payload.right?.left } }));
	client.onResponse("GetFolder").assert(({ payload }) => payload?.folders.a?.folders.b?.target?.url === "u");`)
		);
		expect(compile([file, right])).toEqual([]);
		const wrong = await output.write(
			"recursive-service.wrong.ts",
			usageOf(`	client.request("GetNode", { payload: { id: "1", children: [{ id: "2", children: [{ id: 3, children: [] }] }] } });
	server.onRequest("GetLeft").mockResponse(() => ({ payload: { size: 1, left: { name: 5 } } }));
	server.onRequest("GetFolder").mockResponse(() => ({ payload: { folders: { a: { folders: { b: { folders: 1 } } } } } }));`)
		);
		const lines = new Set(compile([wrong]).map((error) => Number(/wrong\.ts:(\d+) /.exec(error)?.[1])));
		expect([...lines]).toEqual([9, 10, 11]);
	});

	describe("messages of the gRPC runtime", () => {
		const EchoSchema = z.object({
			Echo: z.object({ request: z.custom<z.ZodType>(), response: z.custom<z.ZodType>() }),
		});
		let file: string;

		beforeAll(async () => {
			file = await output.generate(path.join(FIXTURES, "runtime-types.proto"), "runtime-types.ts");
		});

		/** Sends a payload through a real server and returns what arrives there and at the client. */
		async function echo(payload: Record<string, unknown>, validateRequests: boolean) {
			const read = await loadSchemas(file);
			const schema = EchoSchema.parse({
				Echo: {
					request: read("runtimeSchema", "Echo", "request"),
					response: read("runtimeSchema", "Echo", "response"),
				},
			});
			const protocol = () =>
				new GrpcUnaryProtocol({
					protoPath: path.join(FIXTURES, "runtime-types.proto"),
					serviceName: "runtime.Runtime",
					schema,
				});
			const address = { host: "127.0.0.1", port: await getFreePort() };
			const server = new Server("server", { protocol: protocol(), listenAddress: address });
			const client = new Client("client", {
				protocol: protocol(),
				targetAddress: address,
				validation: { validateRequests },
			});
			const received: unknown[] = [];
			const result = await new TestScenario({ name: "echo", components: [server, client] }).run(
				testCase("echo", (test) => {
					test.use(client).request("Echo", { payload });
					test
						.use(server)
						.onRequest("Echo")
						.mockResponse((request) => {
							const message = z.object({ payload: z.unknown() }).parse(request);
							received.push(message.payload);
							return { payload: message.payload };
						});
					test
						.use(client)
						.onResponse("Echo")
						.assert("is received", (response) => {
							received.push(z.object({ payload: z.unknown() }).parse(response).payload);
							return true;
						});
				})
			);
			return { result, received };
		}

		it("T-CLI-06 accepts a message with every type as the runtime delivers it", async () => {
			expect(compile([file])).toEqual([]);
			const sent = {
				signed: "-9007199254740993",
				unsigned: "18446744073709551615",
				fixed: "5",
				zigzag: "-5",
				small: 1,
				ratio: 0.5,
				flag: true,
				data: Buffer.from("data"),
				color: "COLOR_RED",
				colors: ["COLOR_RED", "COLOR_UNSPECIFIED"],
				at: { seconds: "1700000000", nanos: 5 },
				took: { seconds: "3", nanos: 0 },
				meta: { fields: { a: { stringValue: "x" }, b: { listValue: { values: [{ numberValue: 1 }] } } } },
				note: { value: "n" },
				big: { value: "7" },
				raw: { value: Buffer.from("raw") },
				any: { type_url: "type/x", value: Buffer.from("any") },
				part: { name: "p" },
				nickname: "nick",
				spare: { name: "s" },
				piece: { name: "q" },
				longs: ["1", "2"],
				counters: { a: "1" },
				by_int: { 1: "a" },
				by_long: { 2: "b" },
				by_flag: { true: "c" },
			};
			const { result, received } = await echo(sent, true);
			expect(result.passed, JSON.stringify(result.testCases[0]?.error)).toBe(true);
			expect(received).toHaveLength(2);
			expect(received[1]).toMatchObject({
				signed: "-9007199254740993",
				unsigned: "18446744073709551615",
				at: { seconds: "1700000000", nanos: 5 },
				color: "COLOR_RED",
				big: { value: "7" },
				any: { type_url: "type/x" },
				piece: { name: "q" },
			});
		});

		it("T-CLI-06 accepts the defaults that the runtime fills in", async () => {
			const { result, received } = await echo({}, false);
			expect(result.passed, JSON.stringify(result.testCases[0]?.error)).toBe(true);
			expect(received[1]).toMatchObject({ signed: "0", at: null, part: null, color: "COLOR_UNSPECIFIED", longs: [] });
		});

		it("T-CLI-06 refuses values of another type", async () => {
			const everything = (await loadSchemas(file))("everythingSchema");
			const { received } = await echo({}, false);
			const message = z.record(z.string(), z.unknown()).parse(received[1]);
			expect(everything.safeParse(message).success).toBe(true);
			for (const wrong of [
				{ signed: 5 },
				{ at: "2024-01-01T00:00:00Z" },
				{ at: { seconds: 1, nanos: 0 } },
				{ data: "text" },
				{ color: 1 },
				{ note: "n" },
				{ counters: { a: 1 } },
			]) {
				expect(everything.safeParse({ ...message, ...wrong }).success, JSON.stringify(wrong)).toBe(false);
			}
		});

		it("T-CLI-08 accepts maps with number, 64-bit and bool keys", async () => {
			const { result, received } = await echo(
				{ by_int: { 1: "a", "-2": "b" }, by_long: { 3: "c" }, by_flag: { true: "d" } },
				false
			);
			expect(result.passed, JSON.stringify(result.testCases[0]?.error)).toBe(true);
			expect(received[1]).toMatchObject({ by_int: { 1: "a", "-2": "b" }, by_flag: { true: "d" } });
		});
	});

	describe("names", () => {
		it("T-CLI-07 puts the parent or the package in front when names are equal", async () => {
			const file = await output.generate(path.join(FIXTURES, "names-a.proto"), "names.ts");
			expect(compile([file])).toEqual([]);
			const names = await exportedConstants(file);
			expect(names).toEqual(
				expect.arrayContaining([
					"outer1ItemSchema",
					"outer2ItemSchema",
					"aUserSchema",
					"bUserSchema",
					"aAccountsSchema",
					"accountsSchema",
				])
			);

			const read = await loadSchemas(file);
			expect(read("outer1ItemSchema").safeParse({ x: "a" }).success).toBe(true);
			expect(read("outer2ItemSchema").safeParse({ y: 1 }).success).toBe(true);
			expect(read("outer2ItemSchema").safeParse({ x: "a" }).success).toBe(false);
			const request = read("requestSchema");
			const message = { kind: "NONE", any: "ANY_NONE", user: { name: "a" }, other: { age: 1 } };
			expect(request.safeParse(message).success).toBe(true);
			expect(request.safeParse({ ...message, other: { name: "a" } }).success).toBe(false);
			expect(read("accountsSchema", "Find", "request").safeParse({ payload: { age: 1 } }).success).toBe(true);
		});

		it("T-CLI-07 refuses names that stay equal", async () => {
			const input = await output.write(
				"conflict.proto",
				`syntax = "proto3";
message Item { int32 a = 1; }
message item { string b = 1; }
service Items { rpc Get (Item) returns (item); }
`
			);
			await expect(output.generate(input, "conflict.ts")).rejects.toMatchObject({
				code: "CLI_NAME_CONFLICT",
				message: expect.stringMatching(
					/"itemSchema" is generated twice in .*: from (message Item and from message item|message item and from message Item)/
				),
			});
		});
	});

	it("T-CLI-04 writes hostile option values as data", async () => {
		const file = await output.generate(path.join(FIXTURES, "hostile.proto"), "hostile.ts");
		expect(compile([file])).toEqual([]);
		const metadata = (await loadSchemas(file))("getMetadataSchema");
		expect(Object.keys(globalThis)).not.toContain("injected");
		const header = "h': z.string() }); globalThis.injected = 'header'; ({ '";
		expect(metadata.safeParse({ authorization: "a", [header]: "b" }).success).toBe(true);
		expect(metadata.safeParse({ authorization: "a" }).success).toBe(false);
	});

	it("T-USE-80 follows .proto files that import each other", async () => {
		const file = await output.generate(path.join(FIXTURES, "circular/first.proto"), "circular.ts");
		expect(compile([file])).toEqual([]);
		const first = (await loadSchemas(file))("firstSchema");
		expect(first.safeParse({ name: "a", second: { size: 1, first: { name: "b", second: null } } }).success).toBe(true);
		expect(first.safeParse({ name: "a", second: { size: 1, first: { name: 1 } } }).success).toBe(false);
	}, 10_000);
});
