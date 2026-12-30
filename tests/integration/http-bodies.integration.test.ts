/**
 * Bodies of the web platform, and values that JSON would lose: what a client, a mock and a proxy put on the
 * connection.
 */

import { setTimeout as sleep } from "node:timers/promises";
import { Client, HttpProtocol, type HttpResponse, Server, type TestCaseBuilder, type TestCaseResult } from "testurio";
import { describe, expect, it, vi } from "vitest";
import {
	call,
	createClient,
	failureOf,
	HOST,
	type SeenRequest,
	startBackend,
	startServer,
} from "../helpers/http-peers";
import { runCase } from "../helpers/run-case";

const POST = { method: "POST", path: "/x" } as const;
const BYTES = Uint8Array.of(0, 1, 254, 255);

function streamOf(...parts: string[]): ReadableStream<Uint8Array> {
	return new Blob(parts).stream();
}

function formOf(): FormData {
	const form = new FormData();
	form.set("title", "Résumé");
	form.set("file", new File([BYTES], "a.bin", { type: "application/x-own" }));
	return form;
}

interface Sent {
	contentType?: string;
	length?: string;
	bytes: Buffer;
}

interface Body {
	create: () => unknown;
	type: string | RegExp;
	/** undefined for a form: its boundary is another one each time */
	bytes?: Buffer;
}

const BODIES: Record<string, Body> = {
	FormData: { create: formOf, type: /^multipart\/form-data; boundary=\S+$/ },
	URLSearchParams: {
		create: () => new URLSearchParams({ q: "a b&c", n: "1" }),
		type: "application/x-www-form-urlencoded;charset=UTF-8",
		bytes: Buffer.from("q=a+b%26c&n=1"),
	},
	Blob: {
		create: () => new Blob(["<a/>"], { type: "image/svg+xml" }),
		type: "image/svg+xml",
		bytes: Buffer.from("<a/>"),
	},
	"Blob without a type": {
		create: () => new Blob([BYTES]),
		type: "application/octet-stream",
		bytes: Buffer.from(BYTES),
	},
	File: { create: () => new File(["x"], "x.csv", { type: "text/csv" }), type: "text/csv", bytes: Buffer.from("x") },
	ArrayBuffer: { create: () => BYTES.buffer.slice(0), type: "application/octet-stream", bytes: Buffer.from(BYTES) },
	Uint16Array: {
		create: () => Uint16Array.of(1, 0x0203),
		type: "application/octet-stream",
		bytes: Buffer.from(Uint16Array.of(1, 0x0203).buffer),
	},
	"a DataView of a part": {
		create: () => new DataView(BYTES.buffer.slice(0), 1, 2),
		type: "application/octet-stream",
		bytes: Buffer.from(BYTES.subarray(1, 3)),
	},
	ReadableStream: {
		create: () => streamOf("one ", "two"),
		type: "application/octet-stream",
		bytes: Buffer.from("one two"),
	},
	"an empty ReadableStream": { create: () => streamOf(), type: "application/octet-stream", bytes: Buffer.alloc(0) },
};

/** What a client puts on the connection */
async function send(body: unknown, headers?: Record<string, string>): Promise<Sent> {
	const { port, seen } = await startBackend();
	const client = await createClient({ port });
	await client.request({ ...POST, headers, body });
	const [{ headers: got, body: bytes }]: SeenRequest[] = seen;
	return { contentType: got["content-type"], length: got["content-length"], bytes };
}

/** What a mock of a scenario puts on the connection */
async function answer(body: unknown, headers?: Record<string, string>): Promise<Sent> {
	const server = new Server("mock", { protocol: new HttpProtocol(), listenAddress: { host: HOST, port: 0 } });
	await server.start();
	try {
		const steps: Parameters<Server["registerHook"]>[0][] = [];
		server
			.createStepBuilder({ phase: "test", testCaseId: "t", registerStep: (step) => steps.push(step) })
			.onRequest("x", POST)
			.mockResponse(() => ({ code: 200, headers, body }));
		for (const step of steps) await server.registerHook(step);
		const response = await call({ port: server.address.port, method: "POST", path: "/x" });
		expect(response.status, response.body.toString()).toBe(200);
		const { "content-type": contentType, "content-length": length } = response.headers;
		return { contentType, length, bytes: response.body };
	} finally {
		await server.stop();
	}
}

describe.each<[string, typeof send]>([
	["a client", send],
	["a mock", answer],
])("T-FC-40: %s sends", (_, put) => {
	it.each(Object.keys(BODIES))("%s", async (name) => {
		const { create, type, bytes } = BODIES[name];
		const sent = await put(create());
		expect(sent.contentType).toEqual(typeof type === "string" ? type : expect.stringMatching(type));
		expect(sent.length).toBe(String(sent.bytes.length));
		if (bytes) expect(sent.bytes).toEqual(bytes);
	});

	it("a form that the other side can parse", async () => {
		const { contentType = "", bytes } = await put(formOf());
		const form = await new Response(new Uint8Array(bytes), { headers: { "content-type": contentType } }).formData();
		expect(form.get("title")).toBe("Résumé");
		const file = form.get("file");
		if (!(file instanceof File)) throw new Error("no file");
		expect([file.name, file.type, await file.bytes()]).toEqual(["a.bin", "application/x-own", BYTES]);
	});

	it.each(Object.keys(BODIES))("%s with the Content-Type of the user", async (name) => {
		const sent = await put(BODIES[name].create(), { "content-type": "application/x-mine" });
		expect(sent.contentType).toBe("application/x-mine");
	});

	it.each<[string, unknown, string, string]>([
		["Buffer", Buffer.from("x"), "application/octet-stream", "x"],
		["Uint8Array", new TextEncoder().encode("x"), "application/octet-stream", "x"],
		["text", "x", "application/json", '"x"'],
		["a Date", new Date(0), "application/json", '"1970-01-01T00:00:00.000Z"'],
		["toJSON()", { toJSON: () => ({ a: {} }) }, "application/json", '{"a":{}}'],
		[
			"an instance with fields",
			new (class {
				a = 1;
			})(),
			"application/json",
			'{"a":1}',
		],
		[
			"an instance whose fields are undefined",
			new (class {
				a = undefined;
			})(),
			"application/json",
			"{}",
		],
		["empty objects and lists", { a: {}, b: [], c: Object.create(null) }, "application/json", '{"a":{},"b":[],"c":{}}'],
		["a text with braces", { a: "{}" }, "application/json", '{"a":"{}"}'],
		["an empty Uint8Array in a field", { a: new Uint8Array() }, "application/json", '{"a":{}}'],
	])("%s as before", async (_name, body, contentType, text) => {
		const sent = await put(body);
		expect([sent.contentType, sent.bytes.toString()]).toEqual([contentType, text]);
	});
});

class Hidden {
	readonly #secret = 1;
	get value() {
		return this.#secret;
	}
}

const LOST: Array<[string, unknown, string, string]> = [
	["a Map", new Map([["a", 1]]), "the Map at body", "write Object.fromEntries(map)"],
	["an empty Map", new Map(), "the Map at body", "write Object.fromEntries(map)"],
	["a Set in a field", { tags: new Set(["a"]) }, "the Set at body.tags", "write Array.from(set)"],
	["a Map in a list", { list: [1, { m: new Map() }] }, "the Map at body.list[1].m", "write Object.fromEntries(map)"],
	["an Error", { error: new TypeError("x") }, "the Error at body.error", "write its message"],
	["a Promise", { user: Promise.resolve(1) }, "the Promise at body.user", "await it first"],
	["a RegExp", { pattern: /x/ }, "the RegExp at body.pattern", "write its source"],
	[
		"a File in a field",
		{ file: new File(["x"], "x") },
		"the File at body.file",
		"make it the whole body, or a field of a FormData",
	],
	["a FormData in a field", { form: new FormData() }, "the FormData at body.form", "make it the whole body"],
	[
		"an instance without own fields",
		new Hidden(),
		"the Hidden at body",
		"write an object with the fields, or give its class toJSON()",
	],
];

describe("T-FC-41: values that JSON would lose", () => {
	it.each(LOST)("%s in a request", async (_, body, place, fix) => {
		const { port, seen } = await startBackend();
		const client = new Client("api", { protocol: new HttpProtocol(), targetAddress: { host: HOST, port } });
		const result = await runCase([client], (test) => {
			test
				.use(client)
				.request("save", { ...POST, body })
				.onResponse();
		});
		expect(result.failure?.code).toBe("ERR_ENCODE");
		expect(result.error).toContain(
			`Failed to encode "save" with json codec on Client "api": JSON would lose ${place} and send {}`
		);
		expect(result.error).toContain(`Fix: ${fix}`);
		expect(seen).toEqual([]);
	});

	it.each(LOST)("%s in the answer of a mock", async (_, body, place, fix) => {
		const { result, status } = await runMock((test, server) =>
			test
				.use(server)
				.onRequest("save", POST)
				.mockResponse(() => ({ code: 200, body }))
		);
		expect(status).toBe(500);
		expect(result.failure?.code).toBe("ERR_ENCODE");
		expect(result.error).toContain(`"save" with json codec on Server "mock": JSON would lose ${place} and send {}`);
		expect(result.error).toContain(`Fix: ${fix}`);
	});

	it("in a transform of a proxy, on the way there and back", async () => {
		const backend = await startBackend();
		for (const method of ["onRequest", "onResponse"] as const) {
			const { result } = await runMock((test, server) => {
				const proxy = test.use(server);
				if (method === "onRequest") {
					proxy.onRequest("save", POST).transform((request) => ({ ...request, body: new Map() }));
				} else {
					proxy.onResponse("save", POST).transform((response) => ({ ...response, body: new Map() }));
				}
			}, backend.port);
			expect(result.failure?.code, method).toBe("ERR_ENCODE");
			expect(result.error).toContain(
				'Failed to encode "POST /x" with json codec on Server "mock": JSON would lose the Map at body and send {}'
			);
		}
	});

	it("a circular body keeps its errors", async () => {
		const body: Record<string, unknown> = {};
		body.self = body;
		const client = await createClient({ port: (await startBackend()).port });
		expect(await failureOf(client.request({ ...POST, body }))).toMatchObject({ code: "ERR_ENCODE" });
		const { result } = await runMock((test, server) =>
			test
				.use(server)
				.onRequest("save", POST)
				.mockResponse(() => ({ code: 200, body }))
		);
		expect(result.failure?.code).toBe("ERR_INVALID_ANSWER");
	});

	it("a FormData and a Blob that are not those of Node", async () => {
		const client = await createClient({ port: (await startBackend()).port });
		for (const name of ["FormData", "Blob"] as const) {
			class Other {
				type = "image/png";
			}
			Object.defineProperty(Other, "name", { value: name });
			vi.stubGlobal(name, Other);
			try {
				const error = await failureOf(client.request({ ...POST, body: new Other() }));
				expect(error.code).toBe("ERR_ENCODE");
				expect(error.message).toContain(`this ${name} is not the one of Node`);
			} finally {
				vi.unstubAllGlobals();
			}
		}
	});
});

/** Calls a mock or a proxy of a scenario from outside: POST /x */
async function runMock(
	build: (test: TestCaseBuilder, server: Server<HttpProtocol>) => unknown,
	targetPort?: number
): Promise<{ result: TestCaseResult; status?: number; body?: string; contentType?: string }> {
	const server: Server<HttpProtocol> = new Server("mock", {
		protocol: new HttpProtocol(),
		listenAddress: { host: HOST, port: 0 },
		targetAddress: targetPort === undefined ? undefined : { host: HOST, port: targetPort },
	});
	const caller = new Client("caller", { protocol: new HttpProtocol(), targetAddress: () => server.address });
	let response: HttpResponse | undefined;
	const result = await runCase([server, caller], (test) => {
		build(test, server);
		test
			.use(caller)
			.request("x", { ...POST, headers: { "content-type": "application/json" }, body: "old" })
			.onResponse()
			.assert((got) => {
				response = got;
				return true;
			});
	});
	const contentType = response?.headers?.["content-type"];
	return { result, status: response?.code, body: String(response?.body), contentType: contentType?.toString() };
}

/** A stream that gives bytes again and again */
function endless() {
	const seen = { pulls: 0, cancelled: 0 };
	const body = new ReadableStream({
		async pull(controller) {
			seen.pulls++;
			await sleep(10);
			controller.enqueue(new Uint8Array(10));
		},
		cancel() {
			seen.cancelled++;
		},
	});
	return { body, seen };
}

describe("T-FC-42: streams", () => {
	it("retry() sends the same bytes with each attempt", async () => {
		const { port, seen } = await startBackend((_, res) => {
			res.writeHead(seen.length < 3 ? 503 : 200).end();
		});
		const client = new Client("api", { protocol: new HttpProtocol(), targetAddress: { host: HOST, port } });
		const result = await runCase([client], (test) => {
			test
				.use(client)
				.request("x", { ...POST, body: streamOf("one ", "two") })
				.retry(({ code }) => code === 503, { interval: 1 })
				.onResponse()
				.assert(({ code }) => code === 200);
		});
		expect(result.passed, result.error).toBe(true);
		expect(seen.map(({ body }) => body.toString())).toEqual(["one two", "one two", "one two"]);
	});

	it("a mock can return the same stream again", async () => {
		const body = streamOf("one ", "two");
		const { port } = await startServer({ code: 200, body });
		for (let attempt = 0; attempt < 2; attempt++) {
			expect((await call({ port })).body.toString()).toBe("one two");
		}
	});

	it("one that was read before", async () => {
		const body = streamOf("one");
		await new Response(body).text();
		const client = await createClient({ port: (await startBackend()).port });
		const error = await failureOf(client.request({ ...POST, body }));
		expect(error.code).toBe("ERR_ENCODE");
		expect(error.message).toContain("the ReadableStream has been read already, or is locked");
		expect(error.message).toContain("Fix: give the body a new stream.");
	});

	it("one that gives texts, and one that fails", async () => {
		const texts = new ReadableStream({
			start(controller) {
				controller.enqueue("text");
				controller.close();
			},
		});
		const broken = () =>
			new ReadableStream({
				pull() {
					throw new Error("disk is gone");
				},
			});
		const { port, seen } = await startBackend();
		const client = await createClient({ port });
		const wrong = await failureOf(client.request({ ...POST, body: texts }));
		expect(wrong.code).toBe("ERR_ENCODE");
		expect(wrong.message).toContain("Fix: the stream has to give bytes. For texts use stream.pipeThrough(");
		const failed = await failureOf(client.request({ ...POST, body: broken() }));
		expect(failed.message).toContain("reading the body failed: disk is gone");
		expect(seen).toEqual([]);

		const { result, status } = await runMock((test, server) =>
			test
				.use(server)
				.onRequest("save", POST)
				.mockResponse(() => ({ code: 200, body: broken() }))
		);
		expect(status).toBe(500);
		expect(result.failure?.code).toBe("ERR_ENCODE");
		expect(result.error).toContain('Failed to encode "save" with http codec on Server "mock"');
	});

	it("one that never ends: the limit of the request holds for it", async () => {
		const { port, seen } = await startBackend();
		const client = await createClient({ port });
		const start = performance.now();
		const error = await failureOf(client.request({ ...POST, body: new ReadableStream(), timeout: 50 }));
		expect(error.code).toBe("ERR_REQUEST_TIMEOUT");
		expect(performance.now() - start).toBeLessThan(1000);
		expect(seen).toEqual([]);
	});

	it("one whose request has ended is cancelled, and the next attempt says so", async () => {
		const client = await createClient({ port: (await startBackend()).port });
		const { body, seen } = endless();
		const error = await failureOf(client.request({ ...POST, body, timeout: 60 }));
		expect(error.code).toBe("ERR_REQUEST_TIMEOUT");
		await vi.waitFor(() => expect(seen.cancelled).toBe(1));
		const { pulls } = seen;
		await sleep(60);
		expect(seen.pulls).toBe(pulls);

		const second = await failureOf(client.request({ ...POST, body, timeout: 60 }));
		expect(second.code).toBe("ERR_ENCODE");
		expect(second.message).toContain("reading the ReadableStream was stopped, because its request had ended");
		expect(second.message).toContain("Fix: give each request a stream of its own, or more time.");
	});

	it("a mock whose stream never ends: the test case says so when the client gives up", async () => {
		const { body, seen } = endless();
		const server = new Server("mock", { protocol: new HttpProtocol(), listenAddress: { host: HOST, port: 0 } });
		const client = new Client("api", { protocol: new HttpProtocol(), targetAddress: () => server.address });
		const result = await runCase([server, client], (test) => {
			test
				.use(client)
				.request("save", { ...POST, timeout: 100 })
				.onResponse();
			test
				.use(server)
				.onRequest("save", POST)
				.mockResponse(() => ({ code: 200, body }));
		});
		expect(result.failure?.code).toBe("ERR_REQUEST_TIMEOUT");
		expect(result.error).not.toContain("Errors outside");
		expect(result.warnings).toMatchObject([
			{ code: "WARN_OPEN_STREAM", details: { component: "mock", operation: "save" } },
		]);
		await vi.waitFor(() => expect(seen.cancelled).toBe(1));
	});

	it("nobody looks at the answer: the test case passes with a warning", async () => {
		const { body, seen } = endless();
		const server = new Server("mock", { protocol: new HttpProtocol(), listenAddress: { host: HOST, port: 0 } });
		const client = new Client("api", { protocol: new HttpProtocol(), targetAddress: () => server.address });
		const result = await runCase([server, client], (test) => {
			test.use(client).request("save", POST);
			test
				.use(server)
				.waitRequest("save", POST)
				.timeout(60)
				.mockResponse(() => ({ code: 200, body }));
		});
		expect(result.warnings.map(({ code }) => code)).toEqual(["WARN_OPEN_STREAM"]);
		await vi.waitFor(() => expect(seen.cancelled).toBe(1));
	});

	it("a stream that ends has no warning", async () => {
		const server = new Server("mock", { protocol: new HttpProtocol(), listenAddress: { host: HOST, port: 0 } });
		const client = new Client("api", { protocol: new HttpProtocol(), targetAddress: () => server.address });
		const result = await runCase([server, client], (test) => {
			test
				.use(server)
				.onRequest("save", POST)
				.mockResponse(() => ({ code: 200, body: streamOf("one") }));
			test
				.use(client)
				.request("save", POST)
				.onResponse()
				.assert(({ body }) => Buffer.from(body as Uint8Array).toString() === "one");
		});
		expect(result.passed, result.error).toBe(true);
		expect(result.warnings).toEqual([]);
	});

	it("a client that stops does not wait for it", async () => {
		const client = await createClient({ port: (await startBackend()).port });
		const failure = failureOf(client.request({ ...POST, body: new ReadableStream() }));
		await client.close();
		expect((await failure).message).toContain("client stopped");
	});
});

describe("T-FC-43: a transform of a proxy", () => {
	it.each(["FormData", "URLSearchParams", "Blob"])("%s brings its own Content-Type", async (name) => {
		const { create, type } = BODIES[name];
		const backend = await startBackend();
		const there = await runMock(
			(test, server) =>
				test
					.use(server)
					.onRequest("x", POST)
					.transform((request) => ({ ...request, body: create() })),
			backend.port
		);
		expect(there.result.passed, there.result.error).toBe(true);
		expect(backend.seen[0].headers["content-type"]).toMatch(type);

		const back = await runMock(
			(test, server) =>
				test
					.use(server)
					.onResponse("x", POST)
					.transform((response) => ({ ...response, body: create() })),
			backend.port
		);
		expect(back.result.passed, back.result.error).toBe(true);
		expect(back.contentType).toMatch(type);
	});

	it("the Content-Type of the hook, and of a body without one", async () => {
		const backend = await startBackend();
		const change = (body: unknown, headers?: Record<string, string>) =>
			runMock(
				(test, server) =>
					test
						.use(server)
						.onRequest("x", POST)
						.transform((request) => ({ ...request, headers: { ...request.headers, ...headers }, body })),
				backend.port
			);
		await change(new URLSearchParams("a=1"), { "content-type": "application/x-mine" });
		await change(streamOf('{"a":1}'));
		expect(backend.seen.map(({ headers, body }) => [headers["content-type"], body.toString()])).toEqual([
			["application/x-mine", "a=1"],
			["application/json", '{"a":1}'],
		]);
	});
});
