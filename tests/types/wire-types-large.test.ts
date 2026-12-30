/** T-11: how much work a large service with a schema is for the compiler. The count is the same on every machine. */

import { execFile } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it } from "vitest";

const ROOT_DIR = path.resolve(import.meta.dirname, "../..");
/** Below temp/ of the repository, which git ignores */
const WORK_DIR = path.join(ROOT_DIR, "temp", `wire-types-large-${process.pid}`);

beforeAll(() => mkdirSync(WORK_DIR, { recursive: true }));
afterAll(() => rmSync(WORK_DIR, { recursive: true, force: true }));

const operationOf = (i: number) => `op${i}: {
	request: z.object({
		method: z.literal("POST"), path: z.literal("/r${i}/{id}"),
		query: z.object({ page: z.number().optional() }).optional(),
		body: z.object({ a: z.number(), b: z.array(z.string()), c${i}: z.object({ d: z.number() }).optional() }),
	}),
	response: z.discriminatedUnion("code", [
		z.object({ code: z.literal(200), body: z.object({
			id: z.number(), n${i}: z.string(), list: z.array(z.object({ x: z.string(), y: z.number().optional() })),
		}) }),
		z.object({ code: z.literal(404), body: z.object({ e: z.string() }) }),
	]),
},`;
/** The same with a brand in the request and one in the response */
const brandedOf = (i: number) =>
	operationOf(i)
		.replace("a: z.number(),", 'a: z.number(), u: z.string().brand<"User">().optional(),')
		.replace("id: z.number(),", 'id: z.number().brand<"Id">(),');
const stepsOf = (i: number) => `
	api.request("op${i}", { method: "POST", path: "/r${i}/1", body: { a: 1, b: [] } })
		.onResponse().assert((r) => r.code === 200 && r.body.n${i} !== "");
	mock.onRequest("op${i}").mockResponse((r) => ({ code: 200, body: { id: Number(r.params.id), n${i}: "", list: [] } }));`;

it.each([
	{ name: "without brands", operation: operationOf },
	{ name: "with two brands in each", operation: brandedOf },
])("T-11: a service with 300 operations, $name", { timeout: 60_000 }, async ({ operation }) => {
	expect(operation(0) === operationOf(0)).toBe(operation === operationOf);
	const numbers = Array.from({ length: 300 }, (_, i) => i);
	writeFileSync(
		path.join(WORK_DIR, "large.ts"),
		`import { Client, HttpProtocol, Server, testCase } from "testurio";
import { z } from "zod";
const at = { host: "a", port: 1 };
const schema = {${numbers.map(operation).join("\n")}};
const client = new Client("client", { protocol: new HttpProtocol({ schema }), targetAddress: at });
const server = new Server("server", { protocol: new HttpProtocol({ schema }), listenAddress: at });
export const all = testCase("all", (test) => {
	const [api, mock] = [test.use(client), test.use(server)];${numbers.map(stepsOf).join("")}
});
`
	);
	const project = path.join(WORK_DIR, "tsconfig.json");
	writeFileSync(
		project,
		JSON.stringify({ extends: path.join(ROOT_DIR, "tsconfig.json"), files: ["large.ts"], include: [] })
	);
	const tsc = path.join(ROOT_DIR, "node_modules/typescript/bin/tsc");
	const options = ["--project", project, "--pretty", "false", "--extendedDiagnostics"];
	const { stdout } = await promisify(execFile)(process.execPath, [tsc, ...options]);
	const count = Number(/^Instantiations:\s+(\d+)/m.exec(stdout)?.[1]);
	expect(count).toBeGreaterThan(0);
	expect(count).toBeLessThan(1_500_000);
});
