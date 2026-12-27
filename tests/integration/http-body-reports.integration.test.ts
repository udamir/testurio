/**
 * Bodies of the web platform in results, reports and messages: readable, without secrets, and not read for it.
 */

import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { AllureReporter } from "@testurio/reporter-allure";
import { Client, HttpProtocol, JsonReporter, Server, scenario, testCase } from "testurio";
import { describeValue, plainValue, redactValue, safeStringify } from "testurio/internal";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HOST } from "../helpers/http-peers";

const SECRET = "hunter2";
const POST = { method: "POST", path: "/x" } as const;

const cleanUps: (() => void)[] = [];
afterEach(() => {
	vi.restoreAllMocks();
	for (const cleanUp of cleanUps.splice(0)) cleanUp();
});

function loginForm(): FormData {
	const form = new FormData();
	form.set("user", "Ada");
	form.set("password", SECRET);
	form.set("note", `token=${SECRET}`);
	form.set("photo", new File(["12345"], "ada.png", { type: "image/png" }));
	return form;
}

const FORM = {
	__type: "FormData",
	entries: [
		["user", "Ada"],
		["password", "***"],
		["note", "token=***"],
		["photo", { __type: "File", name: "ada.png", type: "image/png", size: 5 }],
	],
};

const PRINTED: Array<[string, () => unknown, unknown]> = [
	["FormData", loginForm, FORM],
	[
		"URLSearchParams",
		() => new URLSearchParams({ user: "Ada", api_key: SECRET }),
		{
			__type: "URLSearchParams",
			entries: [
				["user", "Ada"],
				["api_key", "***"],
			],
		},
	],
	["Blob", () => new Blob([SECRET], { type: "text/plain" }), { __type: "Blob", type: "text/plain", size: 7 }],
	["ReadableStream", () => new Blob([SECRET]).stream(), { __type: "ReadableStream" }],
	[
		"ArrayBuffer",
		() => new TextEncoder().encode(`password=${SECRET}`).buffer,
		{ __type: "ArrayBuffer", length: 16, hex: `${Buffer.from("password=").toString("hex")}***` },
	],
	[
		"DataView",
		() => new DataView(new TextEncoder().encode(`..password=${SECRET}`).buffer, 2),
		{ __type: "DataView", length: 16, hex: `${Buffer.from("password=").toString("hex")}***` },
	],
];

describe("T-FC-44: bodies of the web platform in reports", () => {
	it.each(PRINTED)("%s", (_, create, printed) => {
		const body = create();
		const holder = { request: { body } };
		const print = (value: unknown) => JSON.parse(safeStringify(value, { maxBytes: Number.POSITIVE_INFINITY }));
		// The note is a text: what prints a result hides the secrets of texts
		expect(print(redactValue(holder))).toEqual({ request: { body: printed } });
		expect(print(plainValue(holder))).toEqual({ request: { body: printed } });
		expect(describeValue(body)).not.toContain(SECRET);
		expect(structuredClone(plainValue(holder))).toBeDefined();
		if (body instanceof ReadableStream) expect(body.locked).toBe(false);
	});

	it("a passed exchange in the results, the JSON and the files of Allure", async () => {
		const { result, printed, files } = await exchange(() => ({ body: loginForm() }));
		expect(result.passed, result.testCases[0].error).toBe(true);
		const metadata = result.testCases[0].steps.map((step) => step.metadata?.request);
		expect(metadata).toContainEqual(expect.objectContaining({ body: FORM }));
		for (const text of [printed, files]) {
			expect(text).toContain("ada.png");
			expect(text).not.toContain(SECRET);
			// The mock got bytes, which are printed as hex
			expect(text).not.toContain(Buffer.from(SECRET).toString("hex"));
		}
	});

	it("a stream is sent although the reports show it", async () => {
		const { result, printed, received } = await exchange(() => ({ body: new Blob(["streamed"]).stream() }));
		expect(result.passed, result.testCases[0].error).toBe(true);
		expect(received).toEqual([new TextEncoder().encode("streamed")]);
		expect(printed).toContain('"__type": "ReadableStream"');
	});

	it("a failed check of a mock that got a form", async () => {
		const { result, printed, files } = await exchange(() => ({ body: loginForm() }), false);
		expect(result.passed).toBe(false);
		for (const text of [result.testCases[0].error ?? "", printed, files]) {
			expect(text).not.toContain(SECRET);
			expect(text).not.toContain(Buffer.from(SECRET).toString("hex"));
		}
	});
});

async function exchange(request: () => { body: unknown }, accepts = true) {
	const server = new Server("mock", { protocol: new HttpProtocol(), listenAddress: { host: HOST, port: 0 } });
	const client = new Client("api", { protocol: new HttpProtocol(), targetAddress: () => server.address });
	const resultsDir = mkdtempSync(path.join(import.meta.dirname, ".temp-bodies-"));
	cleanUps.push(() => rmSync(resultsDir, { recursive: true, force: true }));
	const lines: string[] = [];
	vi.spyOn(console, "log").mockImplementation((...args) => void lines.push(args.join(" ")));
	const received: unknown[] = [];
	const run = scenario({ name: "bodies", components: [server, client] });
	run.addReporter(new JsonReporter());
	run.addReporter(new AllureReporter({ resultsDir, includePayloads: true }));
	const result = await run.run(
		testCase("upload", (test) => {
			test
				.use(server)
				.onRequest("x", POST)
				.assert("accepts it", ({ body }) => {
					received.push(body);
					return accepts;
				})
				.mockResponse(() => ({ code: 200, body: new URLSearchParams({ secret: SECRET, id: "7" }) }));
			test
				.use(client)
				.request("x", { ...POST, ...request() })
				.onResponse()
				.assert(({ body }) => String(body).endsWith("id=7"));
		})
	);
	const files = readdirSync(resultsDir)
		.map((name) => readFileSync(path.join(resultsDir, name), "utf8"))
		.join("\n");
	return { result, printed: lines.join("\n"), files, received };
}
