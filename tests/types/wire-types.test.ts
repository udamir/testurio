/**
 * The types of a component with a schema say what is on the wire: what the schemas accept, not what they return.
 * The compiler checks this, here against the sources and in tests/packages against the built packages.
 */

import { KafkaAdapter } from "@testurio/adapter-kafka";
import { RedisPubSubAdapter } from "@testurio/adapter-redis";
import { GrpcStreamProtocol, GrpcUnaryProtocol } from "@testurio/protocol-grpc";
import { TcpProtocol } from "@testurio/protocol-tcp";
import { WebSocketProtocol } from "@testurio/protocol-ws";
import {
	AsyncClient,
	AsyncServer,
	Client,
	HttpProtocol,
	type InferAsyncMessages,
	type InferMQTopics,
	type InferSyncService,
	Publisher,
	Server,
	Subscriber,
	type TestCaseBuilder,
} from "testurio";
import { describe, expectTypeOf, it } from "vitest";
import { z } from "zod";
import { z as z3 } from "zod/v3";

/** The input and the output of every field are different */
const Message = z.object({
	day: z.coerce.date<string>(),
	size: z.string().transform((text) => text.length),
	currency: z.string().default("USD"),
});
type Wire = { day: string; size: string; currency?: string | undefined };
type Result = { day: Date; size: number; currency: string };
const SENT = { day: "2026-01-01", size: "abc" };

const at = { host: "localhost", port: 1 };
const proto = { protoPath: "" };

const orders = {
	add: {
		request: z.object({
			method: z.literal("POST"),
			path: z.literal("/orders/{id}"),
			query: z.object({
				page: z.number(),
				all: z.boolean().optional(),
				ids: z.array(z.string()),
				counts: z.array(z.number()).optional(),
				sort: z.enum(["asc", "desc"]).default("asc"),
				size: z.coerce.number(),
			}),
			headers: z.object({ "x-n": z.number().optional() }).optional(),
			body: Message,
		}),
		response: z.object({ code: z.literal(200), body: Message }),
	},
};
const ADD = {
	method: "POST" as const,
	path: "/orders/1" as const,
	query: { page: 2, ids: ["x"], size: 1 },
	body: SENT,
};
const api = new Client("api", { protocol: new HttpProtocol({ schema: orders }), targetAddress: at });
const mock = new Server("mock", { protocol: new HttpProtocol({ schema: orders }), listenAddress: at });
const proxy = new Server("proxy", {
	protocol: new HttpProtocol({ schema: orders }),
	listenAddress: at,
	targetAddress: at,
});

const calls = { Get: { request: z.object({ payload: Message }), response: z.object({ payload: Message }) } };
const grpc = new Client("grpc", { protocol: new GrpcUnaryProtocol({ ...proto, schema: calls }), targetAddress: at });
const grpcMock = new Server("grpcMock", {
	protocol: new GrpcUnaryProtocol({ ...proto, schema: calls }),
	listenAddress: at,
});

const chat = { clientMessages: { ask: Message }, serverMessages: { tell: Message } };
const socket = new WebSocketProtocol({ schema: chat });
const ws = new AsyncClient("ws", { protocol: socket, targetAddress: at });
const wsProxy = new AsyncServer("wsProxy", { protocol: socket, listenAddress: at, targetAddress: at });
const tcp = new AsyncClient("tcp", { protocol: new TcpProtocol({ schema: chat }), targetAddress: at });
const tcpProxy = new AsyncServer("tcpProxy", {
	protocol: new TcpProtocol({ schema: chat }),
	listenAddress: at,
	targetAddress: at,
});
const talk = new GrpcStreamProtocol({ ...proto, schema: chat });
const stream = new AsyncClient("stream", { protocol: talk, targetAddress: at });
const streamProxy = new AsyncServer("streamProxy", { protocol: talk, listenAddress: at, targetAddress: at });

const kafka = new KafkaAdapter({ brokers: ["localhost:9092"] });
const redis = new RedisPubSubAdapter({ host: "localhost" });
const topics = { orders: Message };

/** Never called: only the types count */
const uses = (_body: (test: TestCaseBuilder) => void) => {};
const isWire = (message: Wire) => {
	expectTypeOf(message).toEqualTypeOf<Wire>();
};

describe("T-01: a message has the type that is sent and that arrives", () => {
	it("T-01: HTTP", () => {
		uses((test) => {
			const request = test.use(api).request("add", ADD);
			request.retry((response) => {
				expectTypeOf(response.body).toEqualTypeOf<Wire>();
				return response.body.currency === undefined;
			});
			test.use(api).request("add", { ...ADD, body: { ...SENT, currency: "EUR" } });
			for (const answer of [
				request.onResponse(),
				test.use(api).onResponse("add"),
				test.use(api).waitResponse("add"),
				test.use(proxy).onResponse("add"),
			]) {
				answer.assert(({ code, body }) => {
					expectTypeOf(code).toEqualTypeOf<200>();
					expectTypeOf(body).toEqualTypeOf<Wire>();
				});
			}
			for (const hook of [test.use(mock).onRequest("add"), test.use(mock).waitRequest("add")]) {
				hook
					.assert(({ body, params }) => {
						expectTypeOf(body).toEqualTypeOf<Wire>();
						expectTypeOf(params).toEqualTypeOf<{ id: string }>();
					})
					.mockResponse(() => ({ code: 200, body: SENT }));
			}
			test
				.use(proxy)
				.onRequest("add")
				.transform((message) => ({ ...message, body: { ...message.body, currency: "EUR" } }))
				.proxy((message) => message);
			test.use(mock).onRequest("add", { matcher: ({ body }) => body.size === "abc" });
		});
	});

	it("T-01: gRPC, unary", () => {
		uses((test) => {
			test.use(grpc).request("Get", { payload: SENT });
			test
				.use(grpc)
				.onResponse("Get")
				.assert(({ payload }) => {
					expectTypeOf(payload).toEqualTypeOf<Wire>();
				});
			test
				.use(grpcMock)
				.onRequest("Get")
				.assert(({ payload }) => {
					expectTypeOf(payload).toEqualTypeOf<Wire>();
				})
				.mockResponse(() => ({ payload: SENT }));
		});
	});

	it("T-01: WebSocket, TCP and gRPC streams", () => {
		uses((test) => {
			for (const steps of [test.use(ws), test.use(tcp), test.use(stream)]) {
				steps.sendMessage("ask", SENT);
				steps.onEvent("tell").assert(isWire);
				steps.waitEvent("tell", { matcher: ({ size }) => size === "abc" }).assert(isWire);
			}
			for (const steps of [test.use(wsProxy), test.use(tcpProxy), test.use(streamProxy)]) {
				steps
					.onMessage("ask")
					.assert(isWire)
					.mockEvent("tell", () => SENT);
				steps.waitMessage("ask").transform((message) => ({ ...message, currency: "EUR" }));
				steps.onEvent("tell").proxy((message) => message);
				steps.waitEvent("tell").assert(isWire);
			}
		});
	});

	it("T-01: queues", () => {
		uses((test) => {
			for (const publisher of [
				test.use(new Publisher("kafka", { adapter: kafka, schema: topics })),
				test.use(new Publisher("redis", { adapter: redis, schema: topics })),
			]) {
				publisher.publish("orders", SENT);
			}
			test
				.use(new Subscriber("kafka", { adapter: kafka, schema: topics }))
				.waitMessage("orders", { matcher: ({ payload }) => payload.size === "abc" })
				.assert(({ topic, payload }) => {
					expectTypeOf(topic).toEqualTypeOf<"orders">();
					expectTypeOf(payload).toEqualTypeOf<Wire>();
				});
			test
				.use(new Subscriber("redis", { adapter: redis, schema: topics }))
				.onMessage("orders")
				.assert(({ payload }) => {
					expectTypeOf(payload).toEqualTypeOf<Wire>();
				});
		});
	});

	it("T-01: the types that a project takes from its schemas", () => {
		expectTypeOf<InferSyncService<typeof orders>["add"]["response"]["body"]>().toEqualTypeOf<Wire>();
		expectTypeOf<InferAsyncMessages<typeof chat>["serverMessages"]["tell"]>().toEqualTypeOf<Wire>();
		expectTypeOf<InferMQTopics<typeof topics>["orders"]>().toEqualTypeOf<Wire>();
	});

	it("T-01: coerce, preprocess(), a default of null, a default in a list, and several answers", () => {
		const schema = {
			get: {
				request: z.object({ method: z.literal("GET"), path: z.literal("/a") }),
				response: z.discriminatedUnion("code", [
					z.object({
						code: z.literal(200),
						body: z.object({
							when: z.coerce.date(),
							n: z.number().nullable().default(null),
							prepared: z.preprocess((given) => given, z.number()),
							list: z.array(z.object({ c: z.string().default("x") })),
						}),
					}),
					z.object({ code: z.literal(202), body: z.object({ state: z.string().default("open") }) }),
				]),
			},
		};
		uses((test) => {
			const client = new Client("c", { protocol: new HttpProtocol({ schema }), targetAddress: at });
			test
				.use(client)
				.onResponse("get")
				.assert((response) => {
					if (response.code === 202) {
						expectTypeOf(response.body).toEqualTypeOf<{ state?: string | undefined }>();
						return;
					}
					expectTypeOf(response.body).toEqualTypeOf<{
						when: unknown;
						n?: number | null | undefined;
						prepared: unknown;
						list: { c?: string | undefined }[];
					}>();
				});
		});
	});
});

/** zod says nothing about the input of z.ZodType<User>, so the type of a message is the one that is written there */
describe("T-13: a schema with the type z.ZodType<User> for a whole message", () => {
	type User = { id: string; age?: number | undefined };
	const UserSchema: z.ZodType<User> = z.object({ id: z.string(), age: z.number().optional() });
	const Get: z.ZodType<{ method: "GET"; path: "/a/{id}"; headers?: { tenant: string } }> = z.object({
		method: z.literal("GET"),
		path: z.literal("/a/{id}"),
	});
	const Found: z.ZodType<{ code: 200; body: User } | { code: 404 }> = z.union([
		z.object({ code: z.literal(200), body: UserSchema }),
		z.object({ code: z.literal(404) }),
	]);
	const users = { users: UserSchema };
	const ask = { clientMessages: { ask: UserSchema }, serverMessages: { tell: UserSchema } };
	const isUser = (message: User) => {
		expectTypeOf(message).toEqualTypeOf<User>();
	};

	it("T-13: queues", () => {
		uses((test) => {
			for (const adapter of [kafka, redis]) {
				const steps = test.use(new Publisher("p", { adapter, schema: users }));
				steps.publish("users", { id: "1", age: 5 });
				// @ts-expect-error the age is a number
				steps.publish("users", { id: "1", age: "old" });
			}
			const steps = test.use(new Subscriber("s", { adapter: kafka, schema: users }));
			steps.waitMessage("users").assert(({ payload }) => isUser(payload));
			steps
				.onMessage("users")
				.validate()
				.assert(({ payload }) => isUser(payload));
			// @ts-expect-error no such field
			steps.onMessage("users").assert(({ payload }) => payload.name === "a");
		});
	});

	it("T-13: messages of a connection", () => {
		uses((test) => {
			const socket = new WebSocketProtocol({ schema: ask });
			const client = test.use(new AsyncClient("c", { protocol: socket, targetAddress: at }));
			const server = test.use(new AsyncServer("s", { protocol: socket, listenAddress: at }));
			client.sendMessage("ask", { id: "1" });
			client.onEvent("tell").assert(isUser);
			server
				.onMessage("ask")
				.assert(isUser)
				.mockEvent("tell", () => ({ id: "1" }));
			// @ts-expect-error the age is a number
			client.sendMessage("ask", { id: "1", age: "old" });
			// @ts-expect-error the id is missing
			server.onMessage("ask").mockEvent("tell", () => ({ age: 5 }));
		});
	});

	it("T-13: requests and responses", () => {
		uses((test) => {
			const protocol = new HttpProtocol({ schema: { get: { request: Get, response: Found } } });
			const client = test.use(new Client("c", { protocol, targetAddress: at }));
			const server = test.use(new Server("s", { protocol, listenAddress: at }));
			client.request("get", { method: "GET", path: "/a/1" });
			client.onResponse("get").assert((response) => {
				if (response.code === 200) isUser(response.body);
			});
			server
				.onRequest("get")
				.assert(({ params, headers }) => params.id === "1" && headers?.tenant === "a")
				.mockResponse(() => ({ code: 200, body: { id: "1" } }));
			// @ts-expect-error another path
			client.request("get", { method: "GET", path: "/b/1" });
			// @ts-expect-error the age is a number
			server.onRequest("get").mockResponse(() => ({ code: 200, body: { id: "1", age: "old" } }));
			const calls = { Get: { request: z.object({ payload: z.string() }), response: Found } };
			new GrpcUnaryProtocol({ ...proto, schema: calls });
		});
	});

	it("T-13: a schema that is made of it, a recursive one, and one with both types", () => {
		interface Tree {
			value: number;
			next?: Tree | undefined;
		}
		const TreeSchema: z.ZodType<Tree> = z.lazy(() => z.object({ value: z.number(), next: TreeSchema.optional() }));
		const Both: z.ZodType<User, { id: number }> = z.any();
		type Of<S extends z.ZodType> = InferMQTopics<{ topic: S }>["topic"];
		expectTypeOf<Of<typeof TreeSchema>>().toEqualTypeOf<Tree>();
		expectTypeOf<Of<typeof Both>>().toEqualTypeOf<{ id: number }>();
		const [optional, nullable] = [UserSchema.optional(), UserSchema.nullable()];
		expectTypeOf<Of<typeof optional>>().toEqualTypeOf<User | undefined>();
		expectTypeOf<Of<typeof nullable>>().toEqualTypeOf<User | null>();
		const lazy = z.lazy(() => UserSchema);
		const refined = UserSchema.refine(({ id }) => id !== "");
		expectTypeOf<Of<typeof lazy>>().toEqualTypeOf<User>();
		expectTypeOf<Of<typeof refined>>().toEqualTypeOf<User>();
		// In a helper
		const publisherOf = <T>(schema: z.ZodType<T>) => new Publisher("p", { adapter: kafka, schema: { topic: schema } });
		uses((test) => {
			test.use(publisherOf(UserSchema)).publish("topic", { id: "1" });
			// @ts-expect-error the id is missing
			test.use(publisherOf(UserSchema)).publish("topic", { age: 1 });
		});
	});

	it("T-13: a schema that converts the message says nothing about what is sent", () => {
		type Of<S extends z.ZodType> = InferMQTopics<{ topic: S }>["topic"];
		const converts = {
			date: z.coerce.date(),
			number: z.coerce.number(),
			text: z.coerce.string(),
			flag: z.coerce.boolean(),
			big: z.coerce.bigint(),
			prepared: z.preprocess((given) => given, UserSchema),
			changed: UserSchema.transform(({ id }) => id.length),
			piped: UserSchema.pipe(z.any()),
			unknown: z.unknown(),
		};
		expectTypeOf<Of<(typeof converts)[keyof typeof converts]>>().toEqualTypeOf<unknown>();
		expectTypeOf<Of<typeof converts.date>>().toEqualTypeOf<unknown>();
		expectTypeOf<Of<typeof converts.number>>().toEqualTypeOf<unknown>();
		expectTypeOf<Of<typeof converts.text>>().toEqualTypeOf<unknown>();
		expectTypeOf<Of<typeof converts.flag>>().toEqualTypeOf<unknown>();
		expectTypeOf<Of<typeof converts.big>>().toEqualTypeOf<unknown>();
		expectTypeOf<Of<typeof converts.prepared>>().toEqualTypeOf<unknown>();
		expectTypeOf<Of<typeof converts.changed>>().toEqualTypeOf<unknown>();
		expectTypeOf<Of<typeof converts.piped>>().toEqualTypeOf<unknown>();
		const anything = z.any();
		expectTypeOf<Of<typeof anything>>().toBeAny();
	});
});

describe("T-14: a schema with the type z.ZodType<User> as a field of a z.object()", () => {
	type User = { id: string; age?: number | undefined };
	type Of<S extends z.ZodType> = InferMQTopics<{ topic: S }>["topic"];
	const UserSchema: z.ZodType<User> = z.object({ id: z.string(), age: z.number().optional() });
	const Query: z.ZodType<{ page: number }> = z.object({ page: z.number() });
	const Envelope = z.object({ user: UserSchema, note: z.string().optional() });

	it("T-14: queues and messages of a connection", () => {
		uses((test) => {
			for (const adapter of [kafka, redis]) {
				const steps = test.use(new Publisher("p", { adapter, schema: { users: Envelope } }));
				steps.publish("users", { user: { id: "1" } });
				// @ts-expect-error the id is a text
				steps.publish("users", { user: { id: 5 } });
			}
			const subscriber = test.use(new Subscriber("s", { adapter: kafka, schema: { users: Envelope } }));
			subscriber.waitMessage("users").assert(({ payload }) => payload.user.id === "1");
			const protocol = new WebSocketProtocol({
				schema: { clientMessages: { ask: Envelope }, serverMessages: { tell: Envelope } },
			});
			const client = test.use(new AsyncClient("c", { protocol, targetAddress: at }));
			const server = test.use(new AsyncServer("s", { protocol, listenAddress: at }));
			client.sendMessage("ask", { user: { id: "1" } });
			server.onMessage("ask").mockEvent("tell", ({ user }) => ({ user }));
			// @ts-expect-error the id is a text
			client.sendMessage("ask", { user: { id: 5 } });
			// @ts-expect-error the id is a text
			server.onMessage("ask").mockEvent("tell", () => ({ user: { id: 5 } }));
		});
	});

	it("T-14: requests and responses", () => {
		const Add = z.object({ method: z.literal("POST"), path: z.literal("/a/{id}"), query: Query, body: UserSchema });
		const Added = z.discriminatedUnion("code", [
			z.object({ code: z.literal(200), body: UserSchema }),
			z.object({ code: z.literal(404), body: z.object({ error: z.string() }) }),
		]);
		uses((test) => {
			const protocol = new HttpProtocol({ schema: { add: { request: Add, response: Added } } });
			const client = test.use(new Client("c", { protocol, targetAddress: at }));
			const server = test.use(new Server("s", { protocol, listenAddress: at }));
			client.request("add", { method: "POST", path: "/a/1", query: { page: 1 }, body: { id: "1" } });
			client.onResponse("add").assert((response) => {
				if (response.code === 200) expectTypeOf(response.body).toEqualTypeOf<User>();
				else expectTypeOf(response.body).toEqualTypeOf<{ error: string }>();
			});
			server
				.onRequest("add")
				.assert(({ body, query }) => body.id === "1" && query.page === 1)
				.mockResponse(({ body }) => ({ code: 200, body }));
			// @ts-expect-error the id is a text
			client.request("add", { method: "POST", path: "/a/1", query: { page: 1 }, body: { id: 5 } });
			// @ts-expect-error the page is a number
			client.request("add", { method: "POST", path: "/a/1", query: { page: "one" }, body: { id: "1" } });
			// @ts-expect-error the id is a text
			server.onRequest("add").mockResponse(() => ({ code: 200, body: { id: 5 } }));
			const Get = { request: z.object({ payload: UserSchema }), response: z.object({ payload: UserSchema }) };
			const grpc = new GrpcUnaryProtocol({ ...proto, schema: { Get } });
			const calls = test.use(new Client("g", { protocol: grpc, targetAddress: at }));
			calls.request("Get", { payload: { id: "1" } });
			// @ts-expect-error the id is a text
			calls.request("Get", { payload: { id: 5 } });
		});
	});

	it("T-14: optional, nullable, with a default, and in the forms of an object", () => {
		const wrapped = z.object({
			a: UserSchema.optional(),
			b: UserSchema.nullable(),
			c: UserSchema.default({ id: "1" }),
		});
		expectTypeOf<Of<typeof wrapped>["a"]>().toEqualTypeOf<User | undefined>();
		expectTypeOf<Of<typeof wrapped>["b"]>().toEqualTypeOf<User | null>();
		expectTypeOf<Of<typeof wrapped>["c"]>().toEqualTypeOf<User | undefined>();
		expectTypeOf<{ b: null }>().toExtend<Of<typeof wrapped>>();
		const strict = z.strictObject({ user: UserSchema });
		const loose = z.looseObject({ user: UserSchema });
		const extended = z.object({ n: z.number() }).extend({ user: UserSchema });
		const either = z.union([strict, z.union([extended, z.object({ none: z.null() })])]);
		expectTypeOf<Of<typeof strict>>().toEqualTypeOf<{ user: User }>();
		expectTypeOf<Of<typeof loose>["user"]>().toEqualTypeOf<User>();
		expectTypeOf<Of<typeof loose>["other"]>().toEqualTypeOf<unknown>();
		expectTypeOf<Of<typeof extended>>().toEqualTypeOf<{ n: number; user: User }>();
		expectTypeOf<Of<typeof either>>().toEqualTypeOf<{ user: User } | { n: number; user: User } | { none: null }>();
	});

	it("T-14: a field that is converted stays unknown", () => {
		const converts = z.object({
			date: z.coerce.date(),
			number: z.coerce.number(),
			text: z.coerce.string(),
			prepared: z.preprocess((given) => given, UserSchema),
			changed: UserSchema.transform(({ id }) => id.length),
			maybe: z.coerce.number().optional(),
			empty: z.coerce.date().nullable(),
			filled: z.coerce.number().default(1),
			prefilled: z.coerce.number().prefault(1),
			caught: z.coerce.number().catch(1),
			later: z.lazy(() => z.coerce.number()),
			twice: z
				.preprocess((given) => given, z.number())
				.nullable()
				.optional(),
			either: z.union([UserSchema, z.coerce.number()]),
			eitherMaybe: z.union([UserSchema, z.coerce.number()]).optional(),
			unknown: z.unknown(),
			user: UserSchema,
		});
		type Fields = Of<typeof converts>;
		type Told = { [K in keyof Fields]-?: unknown extends Fields[K] ? never : K }[keyof Fields];
		expectTypeOf<Told>().toEqualTypeOf<"user">();
		// The same for a whole message
		const maybe = z.coerce.number().optional();
		const either = z.union([UserSchema, z.coerce.number()]);
		expectTypeOf<Of<typeof maybe>>().toEqualTypeOf<unknown>();
		expectTypeOf<Of<typeof either>>().toEqualTypeOf<unknown>();
	});

	it("T-14: deeper fields stay unknown, and other schemas keep their type", () => {
		const deep = z.object({ list: z.array(UserSchema), inner: z.object({ user: UserSchema }) });
		expectTypeOf<Of<typeof deep>>().toEqualTypeOf<{ list: unknown[]; inner: { user: unknown } }>();
		const [color, anything] = [z.enum(["red", "green"]), z.object({ any: z.any(), n: z.number().default(1) })];
		expectTypeOf<Of<typeof color>>().toEqualTypeOf<"red" | "green">();
		expectTypeOf<Of<typeof anything>["any"]>().toBeAny();
		expectTypeOf<Of<typeof anything>["n"]>().toEqualTypeOf<number | undefined>();
		expectTypeOf<Of<z.ZodObject>>().toEqualTypeOf<z.input<z.ZodObject>>();
	});
});

describe("T-07: the values of a query in a hook of a server have the type of the schema, those of the headers are texts", () => {
	it("T-07: with a schema, before and after validate()", () => {
		uses((test) => {
			const hook = test.use(mock).onRequest("add");
			for (const checked of [hook, hook.validate()]) {
				checked.assert(({ query, headers }) => {
					expectTypeOf(query.page).toEqualTypeOf<number>();
					expectTypeOf(query.all).toEqualTypeOf<boolean | undefined>();
					expectTypeOf(query.ids).toEqualTypeOf<string | string[]>();
					expectTypeOf(query.counts).toEqualTypeOf<number | number[] | undefined>();
					expectTypeOf(query.sort).toEqualTypeOf<"asc" | "desc" | undefined>();
					expectTypeOf(query.size).toEqualTypeOf<number>();
					expectTypeOf(headers?.["x-n"]).toEqualTypeOf<`${number}` | undefined>();
				});
			}
			hook.assert(({ query }) => query.page === 2 || query.page > 0 || query.all === true);
			// @ts-expect-error the schema says number
			hook.assert(({ query }) => query.page === "2");
			// @ts-expect-error the schema says boolean
			hook.assert(({ query }) => query.all === "true");
			// @ts-expect-error a list with one value is the value
			hook.assert(({ query }) => query.counts?.length === 1);
		});
	});

	it("T-07: a value can be written, and the request goes to a helper with the type of the client", () => {
		type Add = InferSyncService<typeof paging>["find"]["request"];
		const paging = {
			find: {
				request: z.object({
					method: z.literal("GET"),
					path: z.literal("/f"),
					query: z.object({ page: z.number(), all: z.boolean().optional() }),
				}),
				response: z.object({ code: z.literal(200) }),
			},
		};
		const isFirst = (request: Add) => request.query.page === 1;
		const isPage = (page: number) => page > 0;
		uses((test) => {
			const protocol = new HttpProtocol({ schema: paging });
			const server = test.use(new Server("s", { protocol, listenAddress: at, targetAddress: at }));
			const hook = server.onRequest("find", { matcher: ({ query }) => query.page === 1 });
			hook.assert((request) => isFirst(request) && isPage(request.query.page));
			hook.proxy((request) => {
				request.query.page = 3;
				request.query.all = false;
				return request;
			});
			hook.assert(({ query }) => {
				// @ts-expect-error the schema says number
				query.page = "3";
				// @ts-expect-error the schema says boolean
				query.all = "false";
			});
			// @ts-expect-error the page is a number
			hook.transform((request) => ({ ...request, query: { page: "3" } }));
			// @ts-expect-error the schema says number
			server.waitRequest("find", { matcher: ({ query }) => query.page === "1" });
		});
	});

	it("T-07: a number or a boolean besides something else", () => {
		const query = z.object({
			text: z.union([z.number(), z.string()]),
			flag: z.union([z.boolean(), z.string()]).optional(),
			size: z.union([z.number(), z.literal("all")]),
			level: z.literal([1, 2]),
			mixed: z.array(z.union([z.number(), z.boolean()])),
			some: z.number().nullable(),
			first: z.number().default(1),
			big: z.bigint(),
		});
		const request = z.object({ method: z.literal("GET"), path: z.literal("/f"), query });
		const schema = { find: { request, response: z.object({ code: z.literal(200) }) } };
		uses((test) => {
			const server = new Server("s", { protocol: new HttpProtocol({ schema }), listenAddress: at });
			test
				.use(server)
				.onRequest("find")
				.assert(({ query }) => {
					expectTypeOf(query.text).toEqualTypeOf<string>();
					expectTypeOf(query.flag).toEqualTypeOf<string | undefined>();
					expectTypeOf(query.size).toEqualTypeOf<number | "all">();
					expectTypeOf(query.level).toEqualTypeOf<1 | 2>();
					expectTypeOf(query.mixed).toEqualTypeOf<number | boolean | Array<number | boolean>>();
					expectTypeOf(query.some).toEqualTypeOf<number | null>();
					expectTypeOf(query.first).toEqualTypeOf<number | undefined>();
					expectTypeOf(query.big).toEqualTypeOf<`${bigint}`>();
				});
		});
	});

	it("T-28: z.coerce.number() in the query is a number, as z.number()", () => {
		const Page = z.coerce.number().brand<"Page">();
		const query = z.object({
			page: z.coerce.number(),
			named: z.coerce.number<number>(),
			text: z.coerce.number<string>(),
			rule: z.coerce.number().int().min(1),
			maybe: z.coerce.number().optional(),
			none: z.coerce.number().nullable(),
			nullish: z.coerce.number().nullish(),
			first: z.coerce.number().default(1),
			list: z.array(z.coerce.number()),
			lists: z.array(z.coerce.number()).optional(),
			fixed: z.union([z.coerce.number(), z.literal("all")]),
			later: z.lazy(() => z.coerce.number()),
			brand: Page,
			flag: z.coerce.boolean(),
			any: z.union([z.coerce.number(), z.string()]),
			piped: z.coerce.number().pipe(z.number().max(3)),
			changed: z.coerce.number().transform(String),
			prepared: z.preprocess(Number, z.number()),
		});
		const answer = z.object({ code: z.literal(200) });
		const [method, path] = [z.literal("GET"), z.literal("/f")];
		const schema = { find: { request: z.object({ method, path, query }), response: answer } };
		uses((test) => {
			const protocol = new HttpProtocol({ schema });
			const server = test.use(new Server("s", { protocol, listenAddress: at, targetAddress: at }));
			const hook = server.onRequest("find", { matcher: ({ query }) => query.page === 1 });
			for (const checked of [hook, hook.validate()]) {
				checked.assert(({ query }) => {
					expectTypeOf(query.page).toEqualTypeOf<number>();
					expectTypeOf(query.named).toEqualTypeOf<number>();
					expectTypeOf(query.text).toEqualTypeOf<number>();
					expectTypeOf(query.rule).toEqualTypeOf<number>();
					expectTypeOf(query.maybe).toEqualTypeOf<number | undefined>();
					expectTypeOf(query.none).toEqualTypeOf<number | null>();
					expectTypeOf(query.nullish).toEqualTypeOf<number | null | undefined>();
					expectTypeOf(query.first).toEqualTypeOf<number | undefined>();
					expectTypeOf(query.list).toEqualTypeOf<number | number[]>();
					expectTypeOf(query.lists).toEqualTypeOf<number | number[] | undefined>();
					expectTypeOf(query.fixed).toEqualTypeOf<number | "all">();
					expectTypeOf(query.later).toEqualTypeOf<number>();
					expectTypeOf(query.brand).toEqualTypeOf<z.output<typeof Page>>();
					expectTypeOf(query.flag).toEqualTypeOf<string | string[]>();
					expectTypeOf(query.any).toEqualTypeOf<string>();
					expectTypeOf(query.piped).toEqualTypeOf<string | string[]>();
					expectTypeOf(query.changed).toEqualTypeOf<string | string[]>();
					expectTypeOf(query.prepared).toEqualTypeOf<string | string[]>();
				});
			}
			hook.assert(({ query }) => query.page === 1 || query.page > 0);
			hook.proxy((request) => {
				request.query.page = 3;
				request.query.text = 3;
				return request;
			});
			hook.proxy((request) => ({ ...request, query: { ...request.query, page: 3 } }));
			hook.transform((request) => ({ ...request, query: { ...request.query, text: 3 } }));

			// @ts-expect-error the server gives a number
			hook.assert(({ query }) => query.page === "1");
			// @ts-expect-error a number has no length
			hook.assert(({ query }) => query.page.length === 1);
			// @ts-expect-error a matcher gets the number too
			server.waitRequest("find", { matcher: ({ query }) => query.page === "1" });
			// @ts-expect-error a list with one value is the value
			hook.assert(({ query }) => query.list.length === 1);
			hook.assert(({ query }) => {
				// @ts-expect-error the hooks have numbers
				query.page = "3";
			});
			// @ts-expect-error a boolean of z.coerce stays a text
			hook.assert(({ query }) => query.flag === true);
			// @ts-expect-error what is piped stays a text
			hook.assert(({ query }) => query.piped === 1);
		});
	});

	it("T-28: a client may send what it could before, and only the query of a server changes", () => {
		const N = z.coerce.number();
		const schema = {
			find: {
				request: z.object({
					method: z.literal("POST"),
					path: z.literal("/f"),
					query: z.object({ page: N }),
					headers: z.object({ n: N }),
					body: z.object({ n: N }),
				}),
				response: z.object({ code: z.literal(200), headers: z.object({ n: N }), body: z.object({ n: N }) }),
			},
		};
		uses((test) => {
			const protocol = new HttpProtocol({ schema });
			const client = test.use(new Client("c", { protocol, targetAddress: at }));
			const find = { method: "POST", path: "/f", headers: { n: 1 }, body: { n: 1 } } as const;
			for (const page of [1, "1", true, ["1", 2], undefined]) client.request("find", { ...find, query: { page } });
			// @ts-expect-error a query cannot send an object
			client.request("find", { ...find, query: { page: {} } });
			client.onResponse("find").assert(({ headers, body }) => {
				expectTypeOf(headers.n).toEqualTypeOf<unknown>();
				expectTypeOf(body.n).toEqualTypeOf<unknown>();
			});
			const server = test.use(new Server("s", { protocol, listenAddress: at }));
			server.onRequest("find").assert(({ query, headers, body }) => {
				expectTypeOf(query.page).toEqualTypeOf<number>();
				expectTypeOf(headers.n).toEqualTypeOf<string | string[]>();
				expectTypeOf(body.n).toEqualTypeOf<unknown>();
			});
			const messages = { clientMessages: { ask: z.object({ n: N }) }, serverMessages: { tell: z.object({ n: N }) } };
			const ws = new WebSocketProtocol({ schema: messages });
			test
				.use(new AsyncServer("ws", { protocol: ws, listenAddress: at }))
				.onMessage("ask")
				.assert(({ n }) => {
					expectTypeOf(n).toEqualTypeOf<unknown>();
				});
		});
	});

	it("T-28: z.coerce.number() of zod 3", () => {
		const query = z3.object({ page: z3.coerce.number(), list: z3.array(z3.coerce.number().int()).optional() });
		const request = z3.object({ method: z3.literal("GET"), path: z3.literal("/f"), query });
		const schema = { find: { request, response: z3.object({ code: z3.literal(200) }) } };
		uses((test) => {
			const server = new Server("s", { protocol: new HttpProtocol({ schema }), listenAddress: at });
			const hook = test.use(server).onRequest("find");
			hook.assert(({ query }) => {
				expectTypeOf(query.page).toEqualTypeOf<number>();
				expectTypeOf(query.list).toEqualTypeOf<number | number[] | undefined>();
			});
			// @ts-expect-error the server gives a number
			hook.assert(({ query }) => query.page === "1");
		});
	});

	it("T-07: with a type of the service", () => {
		interface Find {
			find: {
				request: {
					method: "GET";
					path: "/f";
					query?: { page: number; tags?: string[]; on?: boolean };
					headers: { n: number };
				};
				response: { code: 200 };
			};
			text: { request: { method: "GET"; path: "/t"; query?: string }; response: { code: 200 } };
		}
		const find = { method: "GET", path: "/f" } as const;
		uses((test) => {
			const server = new Server("s", { protocol: new HttpProtocol<Find>(), listenAddress: at, targetAddress: at });
			test
				.use(server)
				.onRequest("find", find)
				.assert(({ query }) => {
					expectTypeOf(query?.page).toEqualTypeOf<number | undefined>();
					expectTypeOf(query?.tags).toEqualTypeOf<string | string[] | undefined>();
					expectTypeOf(query?.on).toEqualTypeOf<boolean | undefined>();
				});
			// What came goes on, and so does what a client may send
			test
				.use(server)
				.onRequest("find", find)
				.proxy((message) => message);
			test
				.use(server)
				.onRequest("find", find)
				.transform((message) => ({ ...message, query: { page: 3 } }));
			const client = new Client("c", { protocol: new HttpProtocol<Find>(), targetAddress: at });
			test.use(client).request("find", { ...find, query: { page: 2, tags: ["a"] }, headers: { n: 1 } });
		});
	});
});

describe("T-23: a message that arrives has the brands of its schema", () => {
	const UserId = z.string().brand<"UserId">();
	type UserId = z.output<typeof UserId>;
	const byId = (id: UserId) => id !== "";
	const Tree = z.object({
		id: UserId,
		get kids() {
			return z.array(Tree).optional();
		},
	});
	const Branded = z.object({
		id: UserId,
		size: z.number().brand<"Size">(),
		maybe: UserId.optional(),
		none: UserId.nullable(),
		missing: UserId.default(UserId.parse("0")),
		list: z.array(UserId),
		map: z.record(z.string(), UserId),
		inner: z.object({ id: UserId, name: z.string() }).optional(),
		form: z.union([z.object({ kind: z.literal("a"), id: UserId }), z.object({ kind: z.literal("b"), n: z.number() })]),
		tree: Tree,
		narrow: z.string().refine((text): text is "x" => text === "x"),
		trimmed: z
			.string()
			.transform((text) => text.trim())
			.brand<"UserId">(),
		coerced: z.coerce.string().brand<"UserId">(),
		name: z.string().default(""),
		both: z.object({ a: UserId, k: z.string() }).and(z.object({ b: z.number().brand<"Size">() })),
		pair: z.tuple([UserId, z.string()]).rest(z.number().brand<"Size">()),
		outer: z.string().default("d").brand<"UserId">(),
		around: z.string().optional().brand<"UserId">(),
		empty: z.string().nullable().brand<"UserId">(),
		either: z.union([z.string(), z.number()]).brand<"Any">(),
		later: z.lazy(() => z.string()).brand<"UserId">(),
		one: z.string().and(z.string().min(1)).brand<"UserId">(),
	});
	type Payload = z.output<typeof Branded>;
	type Arrived = Omit<z.input<typeof Branded>, never>;
	const sent = {
		id: "1",
		size: 1,
		none: null,
		list: ["1"],
		map: { a: "1" },
		form: { kind: "a" as const, id: "1" },
		tree: { id: "1", kids: [{ id: "2" }] },
		narrow: "x",
		trimmed: "1",
		coerced: 1,
		both: { a: "1", k: "", b: 1 },
		pair: ["1", "", 1, 2] satisfies [string, string, ...number[]],
		empty: null,
		either: "x",
		later: "1",
		one: "1",
	};
	/** What every step must give, and what it must not */
	const check = (message: {
		id: UserId;
		size: Payload["size"];
		maybe?: UserId | undefined;
		none: UserId | null;
		missing?: UserId | undefined;
		list: UserId[];
		map: Record<string, UserId>;
		inner?: { id: UserId; name: string } | undefined;
		form: { kind: "a"; id: UserId } | { kind: "b"; n: number };
		tree: { id: UserId; kids?: Array<{ id: UserId }> | undefined };
		narrow: string;
		trimmed: string;
		coerced: unknown;
		name?: string | undefined;
		both: { a: UserId; k: string; b: Payload["size"] };
		pair: [UserId, string, ...Array<Payload["size"]>];
		outer?: UserId | undefined;
		around?: UserId | undefined;
		empty: UserId | null;
		either: Payload["either"];
		later: UserId;
		one: UserId;
	}) => byId(message.id);

	it("T-23: requests and responses", () => {
		const add = {
			request: z.object({
				method: z.literal("POST"),
				path: z.literal("/a"),
				query: z.object({ id: UserId, size: z.number().brand<"Size">() }),
				body: Branded,
			}),
			response: z.object({ code: z.literal(200), body: Branded }),
		};
		const call = { method: "POST", path: "/a", query: { id: "1", size: 1 }, body: sent } as const;
		uses((test) => {
			const protocol = new HttpProtocol({ schema: { add } });
			const client = test.use(new Client("c", { protocol, targetAddress: at }));
			const server = test.use(new Server("s", { protocol, listenAddress: at, targetAddress: at }));
			client.request("add", { ...call, body: { ...sent, list: [...sent.list] } });
			client.onResponse("add").assert(({ body }) => check(body));
			client
				.onResponse("add")
				.validate()
				.assert(({ body }) => {
					expectTypeOf(body.id).toEqualTypeOf<UserId>();
					expectTypeOf(body.maybe).toEqualTypeOf<UserId | undefined>();
					expectTypeOf(body.none).toEqualTypeOf<UserId | null>();
					expectTypeOf(body.missing).toEqualTypeOf<UserId | undefined>();
					expectTypeOf(body.name).toEqualTypeOf<string | undefined>();
					expectTypeOf(body.narrow).toEqualTypeOf<string>();
					expectTypeOf(body.trimmed).toEqualTypeOf<string>();
					expectTypeOf(body.coerced).toEqualTypeOf<Arrived["coerced"]>();
					expectTypeOf(body.both.a).toEqualTypeOf<UserId>();
					expectTypeOf(body.both.k).toEqualTypeOf<string>();
					expectTypeOf(body.pair[0]).toEqualTypeOf<UserId>();
					expectTypeOf(body.pair[1]).toEqualTypeOf<string>();
					expectTypeOf(body.outer).toEqualTypeOf<UserId | undefined>();
					expectTypeOf(body.around).toEqualTypeOf<UserId | undefined>();
					expectTypeOf(body.empty).toEqualTypeOf<UserId | null>();
					expectTypeOf(body.later).toEqualTypeOf<UserId>();
					return body.tree.kids?.every((kid) => kid.kids?.every(({ id }) => byId(id)));
				});
			server
				.onRequest("add", { matcher: ({ body }) => byId(body.id) })
				.assert(({ body, query }) => check(body) && byId(query.id) && query.size > 0)
				.mockResponse(() => ({ code: 200, body: sent }));
			server.onRequest("add").proxy((request) => ({ ...request, body: sent }));
			server
				.onResponse("add")
				.assert(({ body }) => check(body))
				.transform((response) => ({ ...response, body: sent }));

			// @ts-expect-error a text of the test has no brand
			client.onResponse("add").assert(() => byId("1"));
			// @ts-expect-error a field without a brand
			client.onResponse("add").assert(({ body }) => byId(body.narrow));
			// @ts-expect-error a field without a brand in and()
			client.onResponse("add").assert(({ body }) => byId(body.both.k));
			// @ts-expect-error a part without a brand in a tuple
			client.onResponse("add").assert(({ body }) => byId(body.pair[1]));
			// @ts-expect-error the default is not filled in, also with a brand around it
			client.onResponse("add").assert(({ body }) => byId(body.outer));
			// @ts-expect-error the brand of another value
			client.onResponse("add").assert(({ body }) => byId(body.either));
			// @ts-expect-error the result of transform() is not in the message
			client.onResponse("add").assert(({ body }) => byId(body.trimmed));
			// @ts-expect-error a conversion says nothing about the message
			client.onResponse("add").assert(({ body }) => byId(body.coerced));
			// @ts-expect-error the default is not filled in
			client.onResponse("add").assert(({ body }) => byId(body.missing));
			// @ts-expect-error the id is a text
			client.request("add", { ...call, body: { ...sent, list: [...sent.list], id: 5 } });
		});
	});

	it("T-23: a brand beside a wider schema of the same kind", () => {
		const Size = z.number().brand<"Size">();
		type Size = z.output<typeof Size>;
		const bySize = (size: Size) => size > 0;
		const Beside = z.object({
			last: z.tuple([z.string(), UserId]),
			first: z.tuple([UserId, z.string()]),
			sizes: z.tuple([z.number(), Size]),
			rest: z.tuple([z.string()], UserId),
			maybe: z.tuple([z.string(), UserId]).optional(),
			list: z.array(z.tuple([z.string(), UserId])),
			empty: z.object({ id: UserId }).and(z.object({})),
			left: z.object({ id: UserId }).and(z.object({ id: z.string() })),
			right: z.object({ id: z.string() }).and(z.object({ id: UserId })),
			plain: z.tuple([z.string(), z.string()]),
		});
		const schema = {
			get: {
				request: z.object({ method: z.literal("GET"), path: z.literal("/b") }),
				response: z.object({ code: z.literal(200), body: Beside }),
			},
		};
		uses((test) => {
			const client = test.use(new Client("c", { protocol: new HttpProtocol({ schema }), targetAddress: at }));
			client.onResponse("get").assert(({ body }) => {
				expectTypeOf(body.last).toEqualTypeOf<[string, UserId]>();
				expectTypeOf(body.first).toEqualTypeOf<[UserId, string]>();
				expectTypeOf(body.sizes).toEqualTypeOf<[number, Size]>();
				expectTypeOf(body.rest).toEqualTypeOf<[string, ...UserId[]]>();
				expectTypeOf(body.maybe).toEqualTypeOf<[string, UserId] | undefined>();
				expectTypeOf(body.list).toEqualTypeOf<Array<[string, UserId]>>();
				expectTypeOf(body.plain).toEqualTypeOf<[string, string]>();
				return [body.last[1], body.first[0], body.empty.id, body.left.id, body.right.id].every(byId);
			});
			client.onResponse("get").assert(({ body }) => bySize(body.sizes[1]));

			// @ts-expect-error the text beside the id has no brand
			client.onResponse("get").assert(({ body }) => byId(body.last[0]));
			// @ts-expect-error the text beside the id has no brand
			client.onResponse("get").assert(({ body }) => byId(body.first[1]));
			// @ts-expect-error the number beside the size has no brand
			client.onResponse("get").assert(({ body }) => bySize(body.sizes[0]));
			// @ts-expect-error only the rest has the brand
			client.onResponse("get").assert(({ body }) => byId(body.rest[0]));
			// @ts-expect-error a tuple without a brand
			client.onResponse("get").assert(({ body }) => byId(body.plain[0]));
		});
	});

	it("T-23: gRPC, connections and queues", () => {
		const Get = { request: z.object({ payload: Branded }), response: z.object({ payload: Branded }) };
		const schema = { clientMessages: { ask: Branded }, serverMessages: { tell: Branded } };
		uses((test) => {
			const unary = new GrpcUnaryProtocol({ ...proto, schema: { Get } });
			const caller = test.use(new Client("c", { protocol: unary, targetAddress: at }));
			caller.request("Get", { payload: sent });
			caller.onResponse("Get").assert(({ payload }) => check(payload));
			const called = test.use(new Server("s", { protocol: unary, listenAddress: at, targetAddress: at }));
			called
				.onRequest("Get")
				.assert(({ payload }) => check(payload))
				.mockResponse(() => ({ payload: sent }));
			called.onRequest("Get").proxy(() => ({ payload: sent }));
			called
				.onResponse("Get")
				.assert(({ payload }) => check(payload))
				.transform(() => ({ payload: sent }));

			const wsProtocol = new WebSocketProtocol({ schema });
			const tcpProtocol = new TcpProtocol({ schema });
			const grpcProtocol = new GrpcStreamProtocol({ ...proto, methodName: "", schema });
			const servers = [
				test.use(new AsyncServer("s", { protocol: wsProtocol, listenAddress: at, targetAddress: at })),
				test.use(new AsyncServer("s", { protocol: tcpProtocol, listenAddress: at, targetAddress: at })),
				test.use(new AsyncServer("s", { protocol: grpcProtocol, listenAddress: at, targetAddress: at })),
			];
			for (const server of servers) {
				server.onMessage("ask", { matcher: ({ id }) => byId(id) }).mockEvent("tell", ({ id }) => ({ ...sent, id }));
				server.waitMessage("ask").assert(check);
				server.onMessage("ask").transform(() => sent);
				server.onEvent("tell").assert(check);
				server.waitEvent("tell").proxy(() => sent);
				server.broadcast("tell", sent);
				// @ts-expect-error the id is a text
				server.onMessage("ask").mockEvent("tell", () => ({ ...sent, id: 5 }));
				// @ts-expect-error a field without a brand
				server.onEvent("tell").assert(({ narrow }) => byId(narrow));
			}
			const clients = [
				test.use(new AsyncClient("c", { protocol: wsProtocol, targetAddress: at })),
				test.use(new AsyncClient("c", { protocol: tcpProtocol, targetAddress: at })),
				test.use(new AsyncClient("c", { protocol: grpcProtocol, targetAddress: at })),
			];
			for (const client of clients) {
				client.sendMessage("ask", sent);
				client.onEvent("tell", { matcher: ({ id }) => byId(id) }).assert(check);
				client.waitEvent("tell").validate().assert(check);
				// @ts-expect-error the id is a text
				client.sendMessage("ask", { ...sent, id: 5 });
			}

			test.use(new Publisher("p", { adapter: kafka, schema: { orders: Branded } })).publish("orders", sent);
			const subscriber = test.use(new Subscriber("s", { adapter: kafka, schema: { orders: Branded } }));
			subscriber.waitMessage("orders").assert(({ payload }) => check(payload));
			// @ts-expect-error a field without a brand
			subscriber.onMessage("orders").assert(({ payload }) => byId(payload.narrow));
		});
	});

	it("T-23: validate(schema)", () => {
		uses((test) => {
			const loose = test.use(new Client("c", { protocol: new HttpProtocol(), targetAddress: at }));
			const checked = loose.onResponse("a").validate(z.object({ body: Branded }));
			checked.assert(({ body }) => check(body));
			// @ts-expect-error a field without a brand
			checked.assert(({ body }) => byId(body.narrow));
		});
	});
});

describe("T-24: breaks that the owner has accepted", () => {
	const User = z.object({ name: z.string(), note: z.string().default("") });

	it("T-24: a function for the result of a schema does not take a message", () => {
		const schema = { get: { request: z.unknown(), response: z.object({ code: z.literal(200), body: User }) } };
		const ofResult = (user: z.infer<typeof User>) => user.note.length === 0;
		const ofMessage = (user: z.input<typeof User>) => user.note === undefined;
		uses((test) => {
			const client = test.use(new Client("c", { protocol: new HttpProtocol({ schema }), targetAddress: at }));
			client.onResponse("get").assert(({ body }) => ofMessage(body));
			// @ts-expect-error `note` may be missing in the message
			client.onResponse("get").assert(({ body }) => ofResult(body));
		});
	});

	it("T-24: a function for a branded object or list takes the input type, one for a branded value any of the two", () => {
		const Id = z.string().brand<"Id">();
		const Account = z.object({ id: Id, name: z.string() }).brand<"Account">();
		const Names = z.array(z.string()).brand<"Names">();
		const body = z.object({ account: Account, names: Names });
		const schema = { get: { request: z.unknown(), response: z.object({ code: z.literal(200), body }) } };
		const ofBranded = (account: z.infer<typeof Account>) => account.name !== "";
		const ofMessage = (account: z.input<typeof Account>) => account.name !== "";
		const ofBrandedNames = (names: z.infer<typeof Names>) => names.length > 0;
		const ofNames = (names: z.input<typeof Names>) => names.length > 0;
		const ofBrandedId = (id: z.infer<typeof Id>) => id !== "";
		const ofId = (id: z.input<typeof Id>) => id !== "";
		uses((test) => {
			const client = test.use(new Client("c", { protocol: new HttpProtocol({ schema }), targetAddress: at }));
			const answer = client.onResponse("get");
			answer.assert(({ body }) => ofMessage(body.account) && ofNames(body.names));
			answer.assert(({ body }) => ofBrandedId(body.account.id) && ofId(body.account.id));
			// @ts-expect-error a message has no brand for the whole object
			answer.assert(({ body }) => ofBranded(body.account));
			// @ts-expect-error a message has no brand for the whole list
			answer.assert(({ body }) => ofBrandedNames(body.names));
		});
	});

	it("T-24: a queue whose schema converts gets its topics from the schema", () => {
		const converts = { orders: z.object({ day: z.coerce.date<string>() }) };
		uses((test) => {
			const publisher = new Publisher("p", { adapter: kafka, schema: converts });
			test.use(publisher).publish("orders", { day: "2026-01-01" });
			// @ts-expect-error the topics are those of the messages, and the schema gives a Date
			new Publisher<InferMQTopics<typeof converts>>("p", { adapter: kafka, schema: converts });
		});
	});

	it("T-24: the annotation of a queue names a field with a default as one that may be missing", () => {
		interface Topics {
			users: { name: string; note: string };
		}
		interface MessageTopics {
			users: { name: string; note?: string };
		}
		const options = { adapter: kafka, schema: { users: User } };
		const inferred = new Publisher("p", options);
		const annotated: Publisher<MessageTopics, KafkaAdapter> = new Publisher("p", options);
		// @ts-expect-error `note` may be missing in what is sent
		const strict: Publisher<Topics, KafkaAdapter> = new Publisher("p", options);
		uses((test) => {
			test.use(inferred).publish("users", { name: "a" });
			test.use(annotated).publish("users", { name: "a" });
			test.use(strict);
		});
	});
});

describe("T-02: wrong uses", () => {
	it("T-02: the result in place of the message", () => {
		const result: Result = { day: new Date(), size: 3, currency: "USD" };
		uses((test) => {
			// @ts-expect-error a number is not what the schema accepts
			test.use(api).request("add", { ...ADD, body: { ...SENT, size: 3 } });
			const request = test.use(mock).onRequest("add");
			// @ts-expect-error the same of a mock
			request.mockResponse(() => ({ code: 200, body: result }));
			// @ts-expect-error the same of a call
			test.use(grpc).request("Get", { payload: result });
			const ask = test.use(wsProxy).onMessage("ask");
			// @ts-expect-error the same of an event
			ask.mockEvent("tell", () => result);
			// @ts-expect-error the same of a message
			test.use(ws).sendMessage("ask", result);
			const publisher = test.use(new Publisher("p", { adapter: kafka, schema: topics }));
			// @ts-expect-error the same of a topic
			publisher.publish("orders", result);
			for (const answer of [test.use(api).onResponse("add"), test.use(api).onResponse("add").validate()]) {
				// @ts-expect-error it may be missing, validate() fills in nothing
				answer.assert(({ body }) => body.currency.length === 3);
				// @ts-expect-error it is a text, validate() converts nothing
				answer.assert(({ body }) => body.day.getTime() > 0);
			}
		});
	});

	it("T-02: names, values of a query, topics and options", () => {
		uses((test) => {
			// @ts-expect-error a query cannot send an object, also with z.coerce
			test.use(api).request("add", { ...ADD, query: { ...ADD.query, size: {} } });
			// @ts-expect-error a name that the schema does not have
			test.use(api).request("add", { ...ADD, query: { page: 1, ids: [], size: 1, off: 1 } });
			// @ts-expect-error an unknown name in the body
			test.use(api).request("add", { ...ADD, body: { day: "", size: "", sice: "" } });
			const publisher = new Publisher("p", { adapter: kafka, schema: topics });
			// @ts-expect-error no such topic
			test.use(publisher).publish("order", SENT);
			// @ts-expect-error an option of another broker
			test.use(publisher).publish("orders", SENT, { correlationId: "1" });
			// @ts-expect-error no such topic
			test.use(new Subscriber("s", { adapter: kafka, schema: topics })).waitMessage("order");
			// @ts-expect-error an unknown option beside a schema
			new Publisher("p", { adapter: kafka, schema: topics, codek: 1 });
			// @ts-expect-error an unknown option beside a schema
			new Subscriber("s", { adapter: kafka, schema: topics, autoSubscribed: true });
			// @ts-expect-error a schema has parse()
			new Subscriber("s", { adapter: kafka, schema: { orders: { pars: () => 1 } } });
		});
	});
});

describe("T-03: validate() and transform() with a schema", () => {
	it("T-03: validate() keeps the message, also after transform() and retry()", () => {
		type Added = { code: 200; body: Wire };
		uses((test) => {
			test
				.use(api)
				.onResponse("add")
				.validate()
				.assert(({ body }) => {
					expectTypeOf(body).toEqualTypeOf<Wire>();
				});
			test
				.use(api)
				.onResponse("add")
				.transform(({ body }) => body)
				.validate()
				.assert(isWire);
			test
				.use(api)
				.request("add", ADD)
				.retry((response): response is Added => response.body.currency === undefined, { timeout: 1 })
				.onResponse()
				.validate();
			for (const steps of [test.use(ws), test.use(tcp), test.use(stream)]) {
				steps.waitEvent("tell").validate().assert(isWire);
			}
			for (const steps of [test.use(wsProxy), test.use(tcpProxy), test.use(streamProxy)]) {
				steps.onMessage("ask").validate().assert(isWire);
			}
			test
				.use(new Subscriber("s", { adapter: kafka, schema: topics }))
				.waitMessage("orders")
				.validate()
				.assert(({ payload }) => {
					expectTypeOf(payload).toEqualTypeOf<Wire>();
				});
		});
	});

	it("T-03: validate(schema) gives what the schema accepts, transform() with parse() its result", () => {
		uses((test) => {
			const Part = z.object({ body: z.object({ currency: z.string() }) });
			test
				.use(api)
				.onResponse("add")
				.validate(Part)
				.assert((message) => {
					expectTypeOf(message).toEqualTypeOf<{ body: { currency: string } }>();
				});
			test
				.use(api)
				.onResponse("add")
				.transform((message) => orders.add.response.parse(message))
				.assert(({ body }) => {
					expectTypeOf(body).toEqualTypeOf<Result>();
				});
			test
				.use(ws)
				.waitEvent("tell")
				.transform((message) => Message.parse(message))
				.assert((message) => {
					expectTypeOf(message).toEqualTypeOf<Result>();
				});
		});
	});
});

describe("T-04: a schema that does not say what it accepts", () => {
	const Own = { parse: (data: unknown): { n: number } => ({ n: Number(data) }) };
	const Untyped = { ...Own, "~standard": { version: 1, vendor: "own" } } as const;

	it("T-04: an own object, and one of Standard Schema without types, has the type of parse()", () => {
		uses((test) => {
			for (const own of [Own, Untyped]) {
				const schema = { clientMessages: { ask: own }, serverMessages: {} };
				const client = new AsyncClient("c", { protocol: new WebSocketProtocol({ schema }), targetAddress: at });
				test.use(client).sendMessage("ask", { n: 1 });
				// @ts-expect-error n is a number
				test.use(client).sendMessage("ask", { n: "1" });
			}
			const publisher = new Publisher("p", { adapter: kafka, schema: { orders: Own } });
			test.use(publisher).publish("orders", { n: 1 });
			// @ts-expect-error n is a number
			test.use(publisher).publish("orders", { n: "1" });
			test
				.use(new Subscriber("s", { adapter: kafka, schema: { orders: Untyped } }))
				.waitMessage("orders")
				.assert(({ payload }) => {
					expectTypeOf(payload).toEqualTypeOf<{ n: number }>();
				});
		});
	});

	it("T-04: an own object that says it with asserts", () => {
		const Check = {
			parse(data: unknown): asserts data is { n: number } {
				z.object({ n: z.number() }).parse(data);
			},
		};
		uses((test) => {
			const subscriber = test.use(new Subscriber("s", { adapter: kafka, schema: { orders: Check } }));
			subscriber.waitMessage("orders").assert(({ payload }) => {
				expectTypeOf(payload).toEqualTypeOf<{ n: number }>();
			});
		});
	});

	it("T-04: topics as a type mean the same as before", () => {
		interface OrderTopics {
			orders: { n: number };
		}
		class Orders extends Publisher<OrderTopics, KafkaAdapter> {}
		class Received extends Subscriber<OrderTopics, KafkaAdapter> {}
		uses((test) => {
			for (const publisher of [
				new Orders("p", { adapter: kafka }),
				new Publisher<OrderTopics>("p", { adapter: kafka }),
				new Publisher<OrderTopics, KafkaAdapter>("p", { adapter: kafka }),
				new Publisher<OrderTopics>("p", { adapter: kafka, schema: { orders: Own } }),
				new Publisher<OrderTopics>("p", { adapter: kafka, schema: { orders: z.object({ n: z.coerce.number() }) } }),
			]) {
				test.use(publisher).publish("orders", { n: 1 });
				// @ts-expect-error n is a number
				test.use(publisher).publish("orders", { n: "1" });
			}
			for (const subscriber of [
				new Received("s", { adapter: kafka }),
				new Subscriber<OrderTopics>("s", { adapter: kafka, schema: { orders: Own } }),
			]) {
				test
					.use(subscriber)
					.waitMessage("orders")
					.assert(({ payload }) => {
						expectTypeOf(payload).toEqualTypeOf<{ n: number }>();
					});
			}
			// @ts-expect-error a schema for another payload
			new Publisher<OrderTopics>("p", { adapter: kafka, schema: { orders: z.object({ m: z.number() }) } });
		});
	});
});
