/**
 * validate() only checks. The next function, the other side and the backend of a proxy get the message as it was sent,
 * and never what the schema returns.
 */

import { runInNewContext } from "node:vm";
import { GrpcStreamProtocol, GrpcUnaryProtocol } from "@testurio/protocol-grpc";
import { TcpProtocol } from "@testurio/protocol-tcp";
import { WebSocketProtocol } from "@testurio/protocol-ws";
import {
	type Address,
	AsyncClient,
	AsyncServer,
	Client,
	HttpProtocol,
	Publisher,
	type SchemaLike,
	Server,
	Subscriber,
	type TestCaseBuilder,
	type TestCaseResult,
} from "testurio";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { newAddress, PROTOCOLS, type ProtocolName } from "../helpers/async-pairs";
import { ANY_PORT, addressOf, shapesOptions, streamClient, streamServer, unaryOptions } from "../helpers/grpc-peers";
import { call, HOST, startBackend } from "../helpers/http-peers";
import { act, runCase } from "../helpers/run-case";
import { createFakeMQAdapter } from "../mocks/fakeMQAdapter";

/** Converts one field, fills in another one, and does not name `size` */
const Body = z.object({
	day: z.string().transform((day) => `CONVERTED ${day}`),
	currency: z.string().default("USD"),
});
const SENT = { day: "2026", size: "abc" };
const POST = { method: "POST", path: "/orders" } as const;

const local = (port = 0): Address => ({ host: HOST, port });
/** The types are in tests/types/validate-types.test.ts */
const untyped = (schema: SchemaLike): SchemaLike => schema;

const HOWS = ["validate()", "validate(schema)"] as const;

/** Without types: the messages are not what these schemas return */
type SyncSchema = Record<string, { request: SchemaLike; response: SchemaLike }>;
type AsyncSchema = { clientMessages: Record<string, SchemaLike>; serverMessages: Record<string, SchemaLike> };

/** The automatic check is off: only validate() checks */
function newProxy(port: number) {
	const headers = z.object({ "X-Tenant": z.string() });
	const schema: SyncSchema = {
		order: {
			request: z.object({ method: z.string(), path: z.string(), headers, body: Body }),
			response: z.object({ code: z.literal(200), body: Body }),
		},
	};
	return new Server("proxy", {
		protocol: new HttpProtocol({ schema }),
		listenAddress: local(),
		targetAddress: local(port),
		validation: { validateRequests: false, validateResponses: false },
	});
}

/** Client, a proxy with these hooks and a backend */
async function throughHttp(
	hooks: (test: TestCaseBuilder, proxy: ReturnType<typeof newProxy>) => void,
	body: unknown = SENT
) {
	const backend = await startBackend((_, res) => {
		res.writeHead(200, { "content-type": "application/json", "x-id": "1" }).end(JSON.stringify(SENT));
	});
	const proxy = newProxy(backend.port);
	let answer: { headers: object; body: unknown } | undefined;
	const result = await runCase([proxy], (test) => {
		hooks(test, proxy);
		act(test, async () => {
			const headers = { "content-type": "application/json", "x-tenant": "t", authorization: "Bearer x" };
			const got = await call({ port: proxy.address.port, ...POST, headers, body: JSON.stringify(body) });
			answer = { headers: got.headers, body: JSON.parse(got.body.toString() || "null") };
		});
	});
	const atBackend = backend.seen.map((request) => ({ ...request, body: JSON.parse(request.body.toString()) }));
	return { result, atBackend, answer };
}

const PLAIN: AsyncSchema = { clientMessages: {}, serverMessages: {} };
const CONVERTS: AsyncSchema = { clientMessages: { ask: Body }, serverMessages: { tell: Body } };
const newAsync = (name: ProtocolName, schema: AsyncSchema) =>
	name === "TCP" ? new TcpProtocol({ schema }) : new WebSocketProtocol({ schema });

describe.each(HOWS)("%s leaves the message as it was sent", (how) => {
	const isRegistered = how === "validate()";

	it("T-01, T-02: HTTP proxy, request and response", async () => {
		const seen: unknown[] = [];
		const see = (message: unknown) => {
			seen.push(message);
		};
		const { result, atBackend, answer } = await throughHttp((test, proxy) => {
			const request = test.use(proxy).onRequest("order", POST);
			const own = untyped(z.object({ headers: z.object({ "x-tenant": z.string() }), body: Body }));
			(isRegistered ? request.validate() : request.validate(own)).assert(see).proxy((message) => message);
			const response = test.use(proxy).onResponse("order", POST);
			const ownAnswer = untyped(z.object({ code: z.literal(200), body: Body }));
			(isRegistered ? response.validate() : response.validate(ownAnswer)).assert(see).proxy((message) => message);
		});

		expect(result.error).toBeUndefined();
		expect(seen).toEqual([
			expect.objectContaining({ path: "/orders", body: SENT }),
			expect.objectContaining({ headers: expect.objectContaining({ "x-id": "1" }), body: SENT }),
		]);
		expect(atBackend).toMatchObject([{ headers: { authorization: "Bearer x", "x-tenant": "t" } }]);
		expect(atBackend[0].body).toEqual(SENT);
		expect(answer).toMatchObject({ headers: { "x-id": "1" } });
		expect(answer?.body).toEqual(SENT);
	});

	it("T-01: HTTP mock and client", async () => {
		const Message = untyped(z.object({ body: Body }));
		const schema: SyncSchema = { order: { request: Message, response: Message } };
		const mock = new Server("mock", { protocol: new HttpProtocol({ schema }), listenAddress: local() });
		const api = new Client("api", { protocol: new HttpProtocol({ schema }), targetAddress: () => mock.address });
		const seen: unknown[] = [];
		const result = await runCase([mock, api], (test) => {
			test.use(api).request("order", { ...POST, body: SENT });
			const request = test.use(mock).onRequest("order", POST);
			(isRegistered ? request.validate() : request.validate(Message)).mockResponse((message) => {
				seen.push(message);
				return { code: 200, headers: { "x-id": "1" }, body: SENT };
			});
			const response = test.use(api).onResponse("order");
			(isRegistered ? response.validate() : response.validate(Message)).assert((message) => {
				seen.push(message);
			});
		});

		expect(result.error).toBeUndefined();
		expect(seen).toEqual([
			expect.objectContaining({ path: "/orders", body: SENT }),
			expect.objectContaining({ headers: expect.objectContaining({ "x-id": "1" }), body: SENT }),
		]);
	});

	it.each(PROTOCOLS)("T-01: %s, proxy, mock and client", async (name) => {
		const [backendAddress, address] = [await newAddress(), await newAddress()];
		const backend = new AsyncServer("backend", { protocol: newAsync(name, PLAIN), listenAddress: backendAddress });
		const proxy = new AsyncServer("proxy", {
			protocol: newAsync(name, CONVERTS),
			listenAddress: address,
			targetAddress: backendAddress,
		});
		const client = new AsyncClient("client", {
			protocol: newAsync(name, CONVERTS),
			targetAddress: address,
			autoConnect: true,
		});
		const own = untyped(Body);
		const seen: unknown[] = [];
		const see = (message: unknown) => {
			seen.push(message);
			return message;
		};
		const result = await runCase([backend, proxy, client], (test) => {
			test.use(client).sendMessage("ask", SENT);
			const ask = test.use(proxy).onMessage("ask");
			(isRegistered ? ask.validate() : ask.validate(own)).proxy(see);
			test
				.use(backend)
				.onMessage("ask")
				.transform(see)
				.mockEvent("tell", () => SENT);
			const tell = test.use(proxy).onEvent("tell");
			(isRegistered ? tell.validate() : tell.validate(own)).transform(see);
			const got = test.use(client).waitEvent("tell");
			(isRegistered ? got.validate() : got.validate(own)).transform(see);
		});

		expect(result.error).toBeUndefined();
		expect(seen).toEqual([SENT, SENT, SENT, SENT]);
	});

	it("T-01: gRPC, unary and stream", async () => {
		/** Does not name `payload` */
		const Item = untyped(z.object({ type: z.string().transform((type) => `CONVERTED ${type}`) }));
		const Unary = untyped(z.object({ payload: Item }));
		const sent = { type: "a", payload: { text: "t" } };
		const seen: unknown[] = [];
		const see = (message: unknown) => {
			seen.push(message);
		};
		const unaryProtocol = () => {
			const schema: SyncSchema = { Echo: { request: Unary, response: Unary } };
			return new GrpcUnaryProtocol({ ...shapesOptions, schema });
		};
		const server = new Server("server", { protocol: unaryProtocol(), listenAddress: ANY_PORT });
		const client = new Client("client", { protocol: unaryProtocol(), targetAddress: addressOf(server) });
		const unary = await runCase([server, client], (test) => {
			test.use(client).request("Echo", { payload: sent });
			const request = test.use(server).onRequest("Echo");
			(isRegistered ? request.validate() : request.validate(Unary)).assert(see).mockResponse(() => ({ payload: sent }));
			const response = test.use(client).onResponse("Echo");
			(isRegistered ? response.validate() : response.validate(Unary)).assert(see);
		});
		expect(unary.error).toBeUndefined();
		expect(seen).toMatchObject([{ payload: sent, metadata: {} }, { payload: sent }]);

		seen.length = 0;
		const streamProtocol = () => {
			const schema: AsyncSchema = { clientMessages: { EchoAll: Item }, serverMessages: { EchoAll: Item } };
			return new GrpcStreamProtocol({ ...shapesOptions, methodName: "EchoAll", schema });
		};
		const streams = new AsyncServer("streams", { protocol: streamProtocol(), listenAddress: ANY_PORT });
		const reader = new AsyncClient("reader", { protocol: streamProtocol(), targetAddress: addressOf(streams) });
		const stream = await runCase([streams, reader], (test) => {
			test.use(reader).connect();
			test.use(reader).sendMessage("EchoAll", sent);
			const message = test.use(streams).onMessage("EchoAll");
			(isRegistered ? message.validate() : message.validate(Item)).assert(see).mockEvent("EchoAll", () => sent);
			const event = test.use(reader).waitEvent("EchoAll");
			(isRegistered ? event.validate() : event.validate(Item)).assert(see);
		});
		expect(stream.error).toBeUndefined();
		expect(seen).toMatchObject([sent, sent]);
	});

	it("T-01: a queue", async () => {
		const adapter = createFakeMQAdapter();
		const publisher = new Publisher("publisher", { adapter });
		const subscriber = new Subscriber("subscriber", { adapter, schema: { orders: untyped(Body) } });
		const seen: unknown[] = [];
		const result = await runCase([publisher, subscriber], (test) => {
			test.use(publisher).publish("orders", SENT, { key: "k" });
			const wait = test.use(subscriber).waitMessage("orders");
			const own = untyped(z.object({ payload: Body }));
			(isRegistered ? wait.validate() : wait.validate(own)).assert(({ topic, key, payload }) => {
				seen.push(topic, key, payload);
			});
		});

		expect(result.error).toBeUndefined();
		expect(seen).toEqual(["orders", "k", SENT]);
	});

	it("T-01: a wrong message fails the test case with the same error as before", async () => {
		const { result, atBackend } = await throughHttp(
			(test, proxy) => {
				const request = test.use(proxy).onRequest("order", POST);
				(isRegistered ? request.validate() : request.validate(untyped(z.object({ body: Body })))).proxy(
					(message) => message
				);
			},
			{ day: 1 }
		);

		expect(result.failure).toMatchObject({ code: "ERR_VALIDATION" });
		expect(result.error).toContain('request "order" of Server "proxy" does not match its schema.');
		expect(result.error).toContain("body.day: Invalid input: expected string, received number");
		expect(atBackend).toEqual([]);
	});
});

/** One message through a queue, checked with this schema */
async function checkOnQueue(payload: unknown, schema: SchemaLike) {
	const adapter = createFakeMQAdapter();
	const [publisher, subscriber] = [new Publisher("p", { adapter }), new Subscriber("s", { adapter })];
	const seen: unknown[] = [];
	const result = await runCase([publisher, subscriber], (test) => {
		test.use(publisher).publish("orders", payload);
		test
			.use(subscriber)
			.waitMessage("orders")
			.validate(schema)
			.assert((message) => {
				seen.push(message.payload);
			});
	});
	return { result, seen };
}

const codeOf = (result: TestCaseResult) => result.failure?.code;

describe("a check that ends later", () => {
	const refused = new Error("does not fit");
	/** Like the promise of a library: no instance of Promise */
	const later = (isRight: boolean) => ({
		// biome-ignore lint/suspicious/noThenProperty: a promise of another library
		then: (done: (value: unknown) => void, fail: (cause: unknown) => void) =>
			isRight ? done("RESULT") : fail(refused),
	});

	it.each<[string, SchemaLike]>([
		["a promise", { parse: async () => "RESULT" }],
		["an object with then()", { parse: () => later(true) }],
		["nothing", { parse: () => {} }],
		["null", { parse: () => null }],
	])("T-03: parse() returns %s, and the message stays", async (_, schema) => {
		const { result, seen } = await checkOnQueue(SENT, schema);
		expect(result.error).toBeUndefined();
		expect(seen).toEqual([SENT]);
	});

	it.each<[string, SchemaLike]>([
		["a promise", { parse: async () => Promise.reject(refused) }],
		["an object with then()", { parse: () => later(false) }],
		["a promise of another realm", { parse: () => runInNewContext('Promise.reject(new Error("does not fit"))') }],
		["the result of parseAsync()", { parse: (data) => z.object({ payload: z.string() }).parseAsync(data) }],
		["nothing, because zod refuses a rule that is async", z.object({ payload: z.any().refine(async () => false) })],
	])("T-03: a failure in %s fails the check", async (_, schema) => {
		const { result, seen } = await checkOnQueue(SENT, schema);
		expect(codeOf(result)).toBe("ERR_VALIDATION");
		expect(seen).toEqual([]);
	});

	it("T-03: a proxy sends nothing before the check has passed", async () => {
		const { result, atBackend } = await throughHttp((test, proxy) => {
			test
				.use(proxy)
				.onRequest("order", POST)
				.validate({ parse: () => later(false) })
				.proxy((message) => message);
		});
		expect(codeOf(result)).toBe("ERR_VALIDATION");
		expect(atBackend).toEqual([]);
	});
});

class Money {
	units = 1;
	note = {};
}

describe("a schema that writes into the message", () => {
	const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
	const write = (value: unknown) => {
		if (isObject(value)) value.added = true;
		return true;
	};
	const Meta = z.object({ meta: z.any() });

	it.each<[string, z.ZodType]>([
		[
			"preprocess() that deletes",
			z.preprocess((body) => {
				if (isObject(body)) delete body.extra;
				return body;
			}, z.object({})),
		],
		["transform() into z.any()", Meta.transform(({ meta }) => write(meta))],
		["transform() into z.looseObject()", z.looseObject({}).transform(({ meta }) => write(meta))],
		["refine() into z.any()", z.any().refine(({ meta }) => write(meta))],
	])("T-10: %s changes nothing, the backend gets what was sent", async (_, schema) => {
		const body = { meta: { a: 1 }, extra: "e" };
		const { result, atBackend } = await throughHttp((test, proxy) => {
			test
				.use(proxy)
				.onRequest("order", POST)
				.validate(untyped(z.object({ body: schema })))
				.proxy((message) => message);
		}, body);
		expect(result.error).toBeUndefined();
		expect(atBackend.map((request) => request.body)).toEqual([body]);
	});

	it("T-10: nor does the schema of a topic, with validate()", async () => {
		const adapter = createFakeMQAdapter();
		const publisher = new Publisher("p", { adapter });
		const given: unknown[] = [];
		const orders = untyped(
			z.any().refine((payload) => {
				given.push(payload);
				// The check of the component comes first, with the message itself
				return given.length === 1 || write(payload);
			})
		);
		const subscriber = new Subscriber("s", { adapter, schema: { orders } });
		const seen: unknown[] = [];
		const result = await runCase([publisher, subscriber], (test) => {
			test.use(publisher).publish("orders", { a: 1 });
			test
				.use(subscriber)
				.waitMessage("orders")
				.validate()
				.assert((message) => {
					seen.push(message.payload);
				});
		});
		expect(result.error).toBeUndefined();
		expect(given).toEqual([{ a: 1 }, { a: 1, added: true }]);
		expect(seen).toEqual([{ a: 1 }]);
	});

	it.each<[string, () => unknown]>([
		["nothing", () => undefined],
		["a Buffer", () => Buffer.from("a")],
		["a function", () => () => 1],
		["an object of a class", () => new Money()],
		["a form", () => new FormData()],
		["a stream", () => new ReadableStream()],
		[
			"a Date, a Map, a File and bytes",
			() => [new Date(0), new Map([["a", 1]]), new File(["a"], "a"), new Uint8Array(1)],
		],
	])("T-10: the message stays beside %s, and the schema sees the same kinds of values", async (_, make) => {
		const [special, meta] = [make(), { list: [{ a: 1 }] }];
		const payload = { special, meta, same: meta };
		let isSame = false;
		const schema = z.object({
			payload: z.any().refine((given) => {
				const kinds = [special, given.special].map((value) => (isObject(value) ? Object.getPrototypeOf(value) : value));
				isSame = kinds[0] === kinds[1] && given.meta === given.same;
				return write(given) && write(given.meta) && write(given.meta.list[0]);
			}),
		});
		const { result, seen } = await checkOnQueue(payload, schema);
		expect(result.error).toBeUndefined();
		expect(isSame).toBe(true);
		expect(seen).toHaveLength(1);
		expect(payload).toEqual({ special, meta: { list: [{ a: 1 }] }, same: { list: [{ a: 1 }] } });
	});

	it("T-10: z.instanceof() accepts a Buffer and an object of a class", async () => {
		const payload = { data: Buffer.from("a"), money: new Money() };
		const schema = z.object({ payload: z.object({ data: z.instanceof(Buffer), money: z.instanceof(Money) }) });
		const { result, seen } = await checkOnQueue(payload, schema);
		expect(result.error).toBeUndefined();
		expect(seen).toEqual([payload]);
	});

	it("T-10: a message that holds itself, holes, a key __proto__ and a frozen part", async () => {
		const loop: Record<string, unknown> = { nested: { a: 1 }, keep: () => 1 };
		loop.self = loop;
		const payload = Object.assign(JSON.parse('{"__proto__":{"p":1}}'), {
			loop,
			// biome-ignore lint/suspicious/noSparseArray: a list with a hole
			holes: [1, , 3, () => 1],
			frozen: Object.freeze({ a: 1, f: () => 1 }),
			none: Object.assign(Object.create(null), { a: 1, f: () => 1 }),
		});
		const found: unknown[] = [];
		const schema = z.object({
			payload: z.any().refine((given) => {
				found.push(given.loop.self === given.loop, given.loop !== loop, 1 in given.holes, given.holes.length);
				found.push(Object.hasOwn(given, "__proto__"), Object.getPrototypeOf(given) === Object.prototype);
				found.push(Object.getPrototypeOf(given.none), given.frozen !== payload.frozen);
				return write(given.loop.nested);
			}),
		});
		const { result } = await checkOnQueue(payload, schema);
		expect(result.error).toBeUndefined();
		expect(found).toEqual([true, true, false, 4, true, true, null, true]);
		expect(loop.nested).toEqual({ a: 1 });
	});

	it("T-10: gRPC with bytes, which arrive as a Buffer", async () => {
		const protocol = { ...unaryOptions, methodName: "Stream" };
		const server = streamServer("server", { protocol });
		const client = streamClient("client", server, { protocol });
		const got: unknown[] = [];
		const result = await runCase([server, client], (test) => {
			test.use(client).connect();
			test.use(client).sendMessage("data", { request_id: "1", data: { key: "k", value: Buffer.from("a") } });
			test
				.use(server)
				.waitMessage("data")
				.validate(
					z.looseObject({ data: z.looseObject({ value: z.instanceof(Buffer) }) }).refine(({ data }) => {
						data.key = "CHANGED";
						return true;
					})
				)
				.assert((message) => {
					got.push(message);
				});
		});
		expect(result.error).toBeUndefined();
		expect(got).toMatchObject([{ data: { key: "k", value: Buffer.from("a") } }]);
	});
});

describe("a conversion on purpose", () => {
	const Order = z.object({ day: z.string().transform((day) => new Date(day)), currency: z.string().default("USD") });
	const sent = { day: "2026-01-01" };

	it("T-06: transform() of a client, and the functions of a proxy and a mock", async () => {
		const mock = new Server("mock", { protocol: new HttpProtocol(), listenAddress: local() });
		const proxy = new Server("proxy", {
			protocol: new HttpProtocol(),
			listenAddress: local(),
			targetAddress: () => mock.address,
		});
		const api = new Client("api", { protocol: new HttpProtocol(), targetAddress: () => proxy.address });
		const Answer = z.object({ code: z.literal(200), body: Order });
		const seen: unknown[] = [];
		const result = await runCase([mock, proxy, api], (test) => {
			test.use(api).request("order", { ...POST, body: sent });
			test
				.use(proxy)
				.onRequest("order", POST)
				.proxy((message) => ({ ...message, body: { ...sent, currency: Order.parse(message.body).currency } }));
			test
				.use(mock)
				.onRequest("order", POST)
				.mockResponse(({ body }) => {
					seen.push(body, Order.parse(body).day.getUTCFullYear());
					return { code: 200, body: sent };
				});
			test
				.use(api)
				.onResponse("order")
				.transform((message) => Answer.parse(message))
				.assert(({ body }) => {
					seen.push(body.day.getUTCFullYear(), body.currency);
				});
		});
		expect(result.error).toBeUndefined();
		expect(seen).toEqual([{ ...sent, currency: "USD" }, 2026, 2026, "USD"]);
	});

	it("T-06: only the payload of a queue message", async () => {
		const adapter = createFakeMQAdapter();
		const [publisher, subscriber] = [new Publisher("p", { adapter }), new Subscriber("s", { adapter })];
		const seen: unknown[] = [];
		const result = await runCase([publisher, subscriber], (test) => {
			test.use(publisher).publish("orders", sent);
			test
				.use(subscriber)
				.waitMessage("orders")
				.transform((message) => ({ ...message, payload: Order.parse(message.payload) }))
				.assert(({ topic, payload }) => {
					seen.push(topic, payload.day.getUTCFullYear(), payload.currency);
				});
		});
		expect(result.error).toBeUndefined();
		expect(seen).toEqual(["orders", 2026, "USD"]);
	});
});

describe("the automatic check", () => {
	it("T-01: gives the schema the message itself, as before, and does not use its result", async () => {
		const adapter = createFakeMQAdapter();
		const given: unknown[] = [];
		const parse = (data: unknown) => {
			given.push(data);
			return "RESULT";
		};
		const publisher = new Publisher("p", { adapter });
		const subscriber = new Subscriber("s", { adapter, schema: { orders: { parse } } });
		const seen: unknown[] = [];
		const result = await runCase([publisher, subscriber], (test) => {
			test.use(publisher).publish("orders", SENT);
			const wait = test.use(subscriber).waitMessage("orders");
			wait.assert((message) => {
				seen.push(message.payload);
			});
		});
		expect(result.error).toBeUndefined();
		expect(seen).toEqual([SENT]);
		expect(given[0]).toBe(seen[0]);
	});
});
