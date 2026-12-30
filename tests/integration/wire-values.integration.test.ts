/**
 * What a step gets is what the other side sent: a schema with a default, a conversion or a transform() changes nothing.
 * The compiler reads this file as well, so the values are equal to their types.
 */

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
	Server,
	Subscriber,
	type TestCaseBuilder,
} from "testurio";
import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import { newAddress } from "../helpers/async-pairs";
import { ANY_PORT, addressOf, shapesOptions } from "../helpers/grpc-peers";
import { call, HOST, startBackend } from "../helpers/http-peers";
import { act, runCase } from "../helpers/run-case";
import { createFakeMQAdapter } from "../mocks/fakeMQAdapter";

const local = (port = 0): Address => ({ host: HOST, port });

const Message = z.object({
	day: z.coerce.date<string>(),
	size: z.string().transform((text) => text.length),
	currency: z.string().default("USD"),
});
type Wire = z.input<typeof Message>;
type Result = z.output<typeof Message>;
const SENT = { day: "2026-01-01", size: "abc" };
const RESULT: Result = { day: new Date("2026-01-01"), size: 3, currency: "USD" };

describe("T-05: a message arrives as it was sent", () => {
	it("T-05: HTTP, answer and request", async () => {
		const schema = {
			add: {
				request: z.object({ method: z.literal("POST"), path: z.literal("/orders"), body: Message }),
				response: z.object({ code: z.literal(200), body: Message }),
			},
		};
		const mock = new Server("mock", { protocol: new HttpProtocol({ schema }), listenAddress: local() });
		const api = new Client("api", { protocol: new HttpProtocol({ schema }), targetAddress: () => mock.address });
		const [messages, results]: [Wire[], Result[]] = [[], []];
		const see = ({ body }: { body: Wire }) => {
			messages.push(body);
		};
		const result = await runCase([mock, api], (test) => {
			test.use(api).request("add", { method: "POST", path: "/orders", body: SENT });
			test
				.use(mock)
				.onRequest("add")
				.assert(see)
				.validate()
				.assert(see)
				.mockResponse(() => ({ code: 200, body: SENT }));
			test
				.use(api)
				.onResponse("add")
				.assert(see)
				.validate()
				.assert(see)
				.transform((answer) => schema.add.response.parse(answer))
				.assert(({ body }) => {
					results.push(body);
				});
		});

		expect(result.error).toBeUndefined();
		expect(messages).toEqual([SENT, SENT, SENT, SENT]);
		expect(results).toEqual([RESULT]);
	});

	const schema = { clientMessages: { ask: Message }, serverMessages: { tell: Message } };
	const PAIRS = {
		WebSocket: (at: Address) => {
			const protocol = new WebSocketProtocol({ schema });
			const server = new AsyncServer("server", { protocol, listenAddress: at });
			const client = new AsyncClient("client", { protocol, targetAddress: at, autoConnect: true });
			const use = (test: TestCaseBuilder) => ({ fromServer: test.use(server), fromClient: test.use(client) });
			return { components: [server, client], use };
		},
		TCP: (at: Address) => {
			const protocol = new TcpProtocol({ schema });
			const server = new AsyncServer("server", { protocol, listenAddress: at });
			const client = new AsyncClient("client", { protocol, targetAddress: at, autoConnect: true });
			const use = (test: TestCaseBuilder) => ({ fromServer: test.use(server), fromClient: test.use(client) });
			return { components: [server, client], use };
		},
	};
	it.each(["WebSocket", "TCP"] as const)("T-05: %s, message and event", async (name) => {
		const { components, use } = PAIRS[name](await newAddress());
		const [messages, results]: [Wire[], Result[]] = [[], []];
		const see = (message: Wire) => {
			messages.push(message);
		};
		const result = await runCase(components, (test) => {
			const { fromServer, fromClient } = use(test);
			fromClient.sendMessage("ask", SENT);
			fromServer
				.onMessage("ask")
				.assert(see)
				.validate()
				.assert(see)
				.mockEvent("tell", () => SENT);
			fromClient
				.waitEvent("tell")
				.assert(see)
				.validate()
				.assert(see)
				.transform((event) => Message.parse(event))
				.assert((event) => {
					results.push(event);
				});
		});

		expect(result.error).toBeUndefined();
		expect(messages).toEqual([SENT, SENT, SENT, SENT]);
		expect(results).toEqual([RESULT]);
	});

	it("T-05: gRPC, unary and stream", async () => {
		const Item = z.object({ type: z.string().transform((text) => text.length), currency: z.string().default("USD") });
		const sent = { type: "abc" };
		const unary = { Echo: { request: z.object({ payload: Item }), response: z.object({ payload: Item }) } };
		const messages: z.input<typeof Item>[] = [];
		const results: z.output<typeof Item>[] = [];
		const see = (item: z.input<typeof Item>) => {
			messages.push(item);
		};
		const protocol = new GrpcUnaryProtocol({ ...shapesOptions, schema: unary });
		const server = new Server("server", { protocol, listenAddress: ANY_PORT });
		const client = new Client("client", { protocol, targetAddress: addressOf(server) });
		const calls = await runCase([server, client], (test) => {
			test.use(client).request("Echo", { payload: sent });
			test
				.use(server)
				.onRequest("Echo")
				.assert(({ payload }) => see(payload))
				.validate()
				.assert(({ payload }) => see(payload))
				.mockResponse(() => ({ payload: sent }));
			test
				.use(client)
				.onResponse("Echo")
				.assert(({ payload }) => see(payload))
				.transform((answer) => unary.Echo.response.parse(answer))
				.assert(({ payload }) => {
					results.push(payload);
				});
		});
		expect(calls.error).toBeUndefined();

		const talk = { clientMessages: { EchoAll: Item }, serverMessages: { EchoAll: Item } };
		const streams = new GrpcStreamProtocol({ ...shapesOptions, methodName: "EchoAll", schema: talk });
		const listener = new AsyncServer("listener", { protocol: streams, listenAddress: ANY_PORT });
		const reader = new AsyncClient("reader", { protocol: streams, targetAddress: addressOf(listener) });
		const events = await runCase([listener, reader], (test) => {
			test.use(reader).connect();
			test.use(reader).sendMessage("EchoAll", sent);
			test
				.use(listener)
				.onMessage("EchoAll")
				.assert(see)
				.mockEvent("EchoAll", () => sent);
			test
				.use(reader)
				.waitEvent("EchoAll")
				.validate()
				.assert(see)
				.transform((event) => Item.parse(event))
				.assert((event) => {
					results.push(event);
				});
		});
		expect(events.error).toBeUndefined();

		expect(messages).toHaveLength(5);
		for (const message of messages) {
			expect(message).toMatchObject(sent);
			expect(message.currency).toBeUndefined();
		}
		expect(results).toEqual([
			{ type: 3, currency: "USD" },
			{ type: 3, currency: "USD" },
		]);
	});

	it("T-05: a queue", async () => {
		const adapter = createFakeMQAdapter();
		const topics = { orders: Message };
		const publisher = new Publisher("publisher", { adapter, schema: topics });
		const subscriber = new Subscriber("subscriber", { adapter, schema: topics });
		const [messages, results]: [Wire[], Result[]] = [[], []];
		const see = ({ payload }: { payload: Wire }) => {
			messages.push(payload);
		};
		const result = await runCase([publisher, subscriber], (test) => {
			test.use(publisher).publish("orders", SENT);
			test
				.use(subscriber)
				.waitMessage("orders")
				.assert(see)
				.validate()
				.assert(see)
				.transform(({ payload }) => Message.parse(payload))
				.assert((payload) => {
					results.push(payload);
				});
		});

		expect(result.error).toBeUndefined();
		expect(messages).toEqual([SENT, SENT]);
		expect(results).toEqual([RESULT]);
	});
});

describe.each([false, true])("T-06: a proxy, with validate(): %s", (isChecked) => {
	const Order = z.object({ name: z.string(), currency: z.string().default("USD") });
	/** An unknown field, and no `currency` */
	const sent = { name: "a", extra: 1 };

	it("T-06: HTTP, the backend gets the request as it was sent", async () => {
		const schema = {
			add: {
				request: z.object({ method: z.literal("POST"), path: z.literal("/a"), body: Order }),
				response: z.object({ code: z.literal(200) }),
			},
		};
		const backend = await startBackend();
		const proxy = new Server("proxy", {
			protocol: new HttpProtocol({ schema }),
			listenAddress: local(),
			targetAddress: local(backend.port),
		});
		const result = await runCase([proxy], (test) => {
			const hook = test.use(proxy).onRequest("add");
			if (isChecked) hook.validate();
			act(test, () =>
				call({
					port: proxy.address.port,
					method: "POST",
					path: "/a",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(sent),
				})
			);
		});

		expect(result.error).toBeUndefined();
		expect(backend.seen.map(({ body }) => JSON.parse(body.toString()))).toEqual([sent]);
	});

	it("T-06: WebSocket, the backend gets the message as it was sent", async () => {
		const [backendAddress, address] = [await newAddress(), await newAddress()];
		const plain = new WebSocketProtocol();
		const backend = new AsyncServer("backend", { protocol: plain, listenAddress: backendAddress });
		const proxy = new AsyncServer("proxy", {
			protocol: new WebSocketProtocol({ schema: { clientMessages: { ask: Order }, serverMessages: {} } }),
			listenAddress: address,
			targetAddress: backendAddress,
		});
		const client = new AsyncClient("client", { protocol: plain, targetAddress: address, autoConnect: true });
		const seen: unknown[] = [];
		const result = await runCase([backend, proxy, client], (test) => {
			test.use(client).sendMessage("ask", sent);
			const hook = test.use(proxy).onMessage("ask");
			if (isChecked) hook.validate();
			test
				.use(backend)
				.waitMessage("ask")
				.assert((message) => {
					seen.push(message);
				});
		});

		expect(result.error).toBeUndefined();
		expect(seen).toEqual([sent]);
	});
});

describe("T-07: the query and the headers in a hook of a server", () => {
	/** With a schema */
	const VALUES = { page: 2, all: true, one: "x", two: ["x", "y"], sort: "asc" };
	/** Without one */
	const FIND = { method: "GET", path: "/f" } as const;
	const QUERY = { page: 2, all: true, one: ["x"], two: ["x", "y"], sort: "asc" } as const;
	const TEXTS = { page: "2", all: "true", one: "x", two: ["x", "y"], sort: "asc" };
	const query = z.object({
		page: z.number(),
		all: z.boolean(),
		one: z.array(z.string()),
		two: z.array(z.string()),
		sort: z.enum(["asc", "desc"]),
	});
	const schema = {
		find: {
			request: z.object({
				method: z.literal("GET"),
				path: z.literal("/f"),
				query,
				headers: z.object({ "x-tenant": z.string() }),
			}),
			response: z.object({ code: z.literal(200) }),
		},
	};

	it("T-07: with a schema a number is a number and true is true, before and after validate()", async () => {
		const mock = new Server("mock", { protocol: new HttpProtocol({ schema }), listenAddress: local() });
		const api = new Client("api", { protocol: new HttpProtocol({ schema }), targetAddress: () => mock.address });
		const seen: unknown[] = [];
		const result = await runCase([mock, api], (test) => {
			const headers = { "x-tenant": "t" };
			test.use(api).request("find", { ...FIND, query: { ...QUERY, one: ["x"], two: ["x", "y"] }, headers });
			test
				.use(mock)
				.onRequest("find", { matcher: ({ query }) => query.page === 2 && query.all === true })
				.assert(({ query, headers }) => {
					seen.push(query, headers["x-tenant"]);
					return query.page === 2;
				})
				.validate()
				.assert(({ query }) => {
					expectTypeOf(query.two).toEqualTypeOf<string | string[]>();
					seen.push(query);
				})
				.mockResponse(() => ({ code: 200 }));
			test.use(api).onResponse("find");
		});

		expect(result.error).toBeUndefined();
		expect(seen).toEqual([VALUES, "t", VALUES]);
	});

	it("T-07: are texts with a type of the service, and a proxy sends them on", async () => {
		interface Api {
			find: {
				request: {
					method: "GET";
					path: "/f";
					query: { page: number; all: boolean; one: string[]; two: string[]; sort: "asc" | "desc" };
				};
				response: { code: 200 };
			};
		}
		const protocol = new HttpProtocol<Api>();
		const mock = new Server("mock", { protocol, listenAddress: local() });
		const proxy = new Server("proxy", { protocol, listenAddress: local(), targetAddress: () => mock.address });
		const api = new Client("api", { protocol, targetAddress: () => proxy.address });
		const seen: unknown[] = [];
		const result = await runCase([mock, proxy, api], (test) => {
			test.use(api).request("find", { ...FIND, query: { ...QUERY, one: ["x"], two: ["x", "y"] } });
			test
				.use(proxy)
				.onRequest("find", FIND)
				.assert(({ query }) => String(query.page) === "2")
				.proxy((message) => ({ ...message, query: { ...message.query, page: 3 } }));
			test
				.use(mock)
				.onRequest("find", FIND)
				.assert(({ query }) => {
					seen.push(query);
				})
				.mockResponse(() => ({ code: 200 }));
			test.use(api).onResponse("find");
		});

		expect(result.error).toBeUndefined();
		expect(seen).toEqual([{ ...TEXTS, page: "3" }]);
	});
});

describe("T-08: the option timeout of a request", () => {
	const GET = { method: "GET", path: "/a", timeout: 5000 } as const;
	const strict = z.strictObject({ method: z.literal("GET"), path: z.literal("/a") });
	const response = z.object({ code: z.literal(200) });

	async function send(request: { method: "GET"; path: "/a" }) {
		const backend = await startBackend();
		const schema = { get: { request: strict, response } };
		const api = new Client("api", { protocol: new HttpProtocol({ schema }), targetAddress: local(backend.port) });
		const result = await runCase([api], (test) => {
			test.use(api).request("get", request);
			test.use(api).onResponse("get");
		});
		return { result, urls: backend.seen.map(({ url }) => url) };
	}

	it("T-08: is not shown to a strict schema", async () => {
		const { result, urls } = await send(GET);
		expect(result.error).toBeUndefined();
		expect(urls).toEqual(["/a"]);
	});

	it("T-08: another unknown name fails the check", async () => {
		const wrong = { ...GET, timeot: 5000 };
		const { result, urls } = await send(wrong);
		expect(result.failure).toMatchObject({ code: "ERR_VALIDATION" });
		expect(result.error).toContain('Unrecognized key: "timeot"');
		expect(urls).toEqual([]);
	});

	it("T-08: is shown to a schema that names it, and to an own object", async () => {
		const backend = await startBackend();
		const seen: unknown[] = [];
		const timeout = z.number().refine((value) => seen.push(value) > 0);
		const own = {
			parse: (data: unknown) => {
				seen.push(data);
				return strict.extend({ timeout }).parse(data);
			},
		};
		for (const request of [strict.extend({ timeout }), own]) {
			const protocol = new HttpProtocol({ schema: { get: { request, response } } });
			const api = new Client("api", { protocol, targetAddress: local(backend.port) });
			const result = await runCase([api], (test) => {
				test.use(api).request("get", GET);
				test.use(api).onResponse("get");
			});
			expect(result.error).toBeUndefined();
		}
		expect(seen).toEqual([5000, GET, 5000]);
	});
});
