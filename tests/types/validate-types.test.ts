/**
 * validate() only checks. validate(schema) gives the type of what the schema accepts, and what a server sends on is a
 * whole message of the service. The compiler checks this, here against the sources and in tests/packages against the
 * built packages.
 */

import { KafkaAdapter } from "@testurio/adapter-kafka";
import { GrpcStreamProtocol, GrpcUnaryProtocol } from "@testurio/protocol-grpc";
import { TcpProtocol } from "@testurio/protocol-tcp";
import { WebSocketProtocol } from "@testurio/protocol-ws";
import {
	AsyncClient,
	AsyncServer,
	type AsyncServerHookBuilder,
	Client,
	HttpProtocol,
	type HttpResponse,
	type SchemaLike,
	Server,
	Subscriber,
	type TestCaseBuilder,
} from "testurio";
import { describe, expectTypeOf, it } from "vitest";
import { z } from "zod";

type Order = { id: string; status: "new" | "paid"; token: string; note?: string };
type Chat = { clientMessages: { order: Order; ping: { seq: number } }; serverMessages: { sent: Order } };
type User = { id: number; name: string };
interface Api {
	buy: {
		request: { method: "POST"; path: "/buy"; body: Order };
		response: { code: 200; body: { ok: boolean } } | { code: 404; body: { error: string } };
	};
	user: {
		request: { method: "GET"; path: "/users/{id}" };
		response: { code: 200; body: User };
	};
}

const at = { host: "localhost", port: 1 };
const POST = { method: "POST", path: "/buy" } as const;

const ws = new AsyncServer("ws", { protocol: new WebSocketProtocol<Chat>(), listenAddress: at, targetAddress: at });
const tcp = new AsyncServer("tcp", { protocol: new TcpProtocol<Chat>(), listenAddress: at, targetAddress: at });
const streamProtocol = new GrpcStreamProtocol<Chat>({ protoPath: "" });
const stream = new AsyncServer("stream", { protocol: streamProtocol, listenAddress: at, targetAddress: at });
const looseWs = new AsyncServer("looseWs", {
	protocol: new WebSocketProtocol(),
	listenAddress: at,
	targetAddress: at,
});
const wsClient = new AsyncClient("wsClient", { protocol: new WebSocketProtocol<Chat>(), targetAddress: at });
const http = new Server("http", { protocol: new HttpProtocol<Api>(), listenAddress: at, targetAddress: at });
const looseHttp = new Server("looseHttp", { protocol: new HttpProtocol(), listenAddress: at, targetAddress: at });
const api = new Client("api", { protocol: new HttpProtocol<Api>(), targetAddress: at });
const looseApi = new Client("looseApi", { protocol: new HttpProtocol(), targetAddress: at });
const grpc = new Client("grpc", { protocol: new GrpcUnaryProtocol({ protoPath: "" }), targetAddress: at });
const adapter = new KafkaAdapter({ brokers: ["localhost:9092"] });
const queue = new Subscriber<{ orders: { id: string; total: number } }, typeof adapter>("queue", { adapter });

/** Names only the status */
const Part = z.object({ status: z.literal("new") });
/** Names every field that an order must have */
const Whole = z.object({ id: z.string(), status: z.literal("new"), token: z.string() });
const PartOfRequest = z.object({ body: Part });
const Request = z.object({ method: z.literal("POST"), path: z.literal("/buy"), body: Whole });
/** The input and the output of every field are different */
const Converts = z.object({
	code: z.literal(200),
	body: z.object({
		day: z.string().transform((text) => new Date(text)),
		length: z
			.string()
			.transform((text) => text.length)
			.pipe(z.number()),
		date: z.codec(z.string(), z.date(), { decode: (text) => new Date(text), encode: (date) => date.toISOString() }),
		currency: z.string().default("USD"),
		id: z.string().brand<"Id">(),
		coerced: z.coerce.date(),
		coercedText: z.coerce.date<string>(),
		prepared: z.preprocess((given: unknown) => String(given), z.string()),
	}),
});
type Sent<TId = string & z.core.$brand<"Id">> = {
	day: string;
	length: string;
	date: string;
	currency?: string | undefined;
	id: TId;
	coerced: unknown;
	coercedText: string;
	prepared: unknown;
};

/** Never called: only the types count */
const uses = (_body: (test: TestCaseBuilder) => void) => {};
const ordersOf = (test: TestCaseBuilder) => [
	test.use(ws).onMessage("order"),
	test.use(tcp).onMessage("order"),
	test.use(stream).waitMessage("order"),
];

describe("the type after validate(schema)", () => {
	it("T-04: is what the schema accepts, with and without a service", () => {
		uses((test) => {
			for (const answer of [test.use(looseApi).onResponse("a"), test.use(looseApi).waitResponse("a")]) {
				answer.validate(Converts).assert((response) => {
					expectTypeOf(response.code).toEqualTypeOf<200>();
					expectTypeOf(response.body).toEqualTypeOf<Sent>();
				});
			}
			test
				.use(api)
				.onResponse("buy")
				.validate(Converts)
				.assert(({ body }) => {
					expectTypeOf(body).toEqualTypeOf<Sent>();
				});
			test
				.use(api)
				.onResponse("buy")
				.validate(z.object({ code: z.literal(200) }))
				.assert((response) => {
					expectTypeOf(response).toEqualTypeOf<{ code: 200 }>();
				});
			// Also for a code and a field that the service does not have
			const Failed = z.object({ code: z.literal(500), body: z.object({ reason: z.string() }) });
			test
				.use(api)
				.onResponse("buy")
				.validate(Failed)
				.assert(({ body }) => body.reason === "");
		});
	});

	it("T-04: the same for the messages of every component", () => {
		uses((test) => {
			const isPart = (message: { status: "new" }) => {
				expectTypeOf(message).toEqualTypeOf<{ status: "new" }>();
			};
			for (const hook of ordersOf(test)) {
				hook.validate(Part).assert(isPart);
			}
			test.use(ws).waitMessage("order").validate(Part).assert(isPart);
			test
				.use(ws)
				.onMessage("order")
				.validate(Part)
				.mockEvent("sent", (order) => {
					expectTypeOf(order).toEqualTypeOf<{ status: "new" }>();
					return { id: "1", token: "t", status: order.status };
				});
			test.use(wsClient).waitEvent("sent").validate(Part).timeout(5).assert(isPart);
			test
				.use(http)
				.onRequest("buy", POST)
				.validate(PartOfRequest)
				.assert(({ body }) => isPart(body))
				.mockResponse(({ body }) => ({ code: 200, body: { ok: body.status === "new" } }));
			const Payload = z.object({ payload: z.object({ total: z.literal(5) }) });
			test
				.use(queue)
				.waitMessage("orders")
				.validate(Payload)
				.assert((message) => {
					expectTypeOf(message).toEqualTypeOf<{ payload: { total: 5 } }>();
				});
			test
				.use(grpc)
				.onResponse("Get")
				.validate(z.object({ payload: z.object({ a: z.string() }) }))
				.assert(({ payload }) => payload.a === "");
		});
	});

	it("T-04: of several checks the last one with a schema decides, and validate() keeps the type", () => {
		uses((test) => {
			test
				.use(ws)
				.onMessage("order")
				.validate(z.object({ id: z.literal("1") }))
				.validate(Part)
				.validate()
				.assert((order) => {
					expectTypeOf(order).toEqualTypeOf<{ status: "new" }>();
				});
			test
				.use(ws)
				.onMessage("order")
				.validate()
				.assert((order) => {
					expectTypeOf(order).toEqualTypeOf<Order>();
				});
			test
				.use(api)
				.onResponse("buy")
				.validate()
				.assert((response) => {
					expectTypeOf(response).toEqualTypeOf<Api["buy"]["response"]>();
				});
		});
	});

	it("T-04: a schema that says nothing about the whole message leaves the type", () => {
		const own = { parse: (data: unknown) => ({ day: new Date(String(data)) }) };
		const slow = { parse: async (data: unknown) => ({ n: Number(data) }) };
		const typed: SchemaLike<User> = { parse: () => ({ id: 1, name: "ann" }) };
		uses((test) => {
			for (const schema of [own, slow, typed]) {
				test
					.use(looseApi)
					.onResponse("a")
					.validate(schema)
					.assert((response) => {
						expectTypeOf(response).toEqualTypeOf<HttpResponse>();
					});
			}
			for (const schema of [own, z.any(), z.unknown()]) {
				test
					.use(ws)
					.onMessage("order")
					.validate(schema)
					.assert((order) => {
						expectTypeOf(order).toEqualTypeOf<Order>();
					});
			}
			// any for a field, as before
			const Any = z.object({ code: z.literal(200), body: z.any() });
			test
				.use(api)
				.onResponse("user")
				.validate(Any)
				.assert(({ body }) => {
					expectTypeOf(body).toBeAny();
				});
		});
	});

	it("T-04: an own check says with asserts what it accepts, another library with ~standard", () => {
		const isUser = (data: unknown): data is User => typeof data === "object" && data !== null && "id" in data;
		const checksUser = {
			parse(data: unknown): asserts data is User {
				if (!isUser(data)) throw new Error("no user");
			},
		};
		const standard = { "~standard": Converts["~standard"], parse: (data: unknown) => Converts.parse(data) };
		uses((test) => {
			test
				.use(looseApi)
				.onResponse("a")
				.validate(checksUser)
				.assert((user) => {
					expectTypeOf(user).toEqualTypeOf<User>();
				});
			test
				.use(looseApi)
				.onResponse("a")
				.validate(standard)
				.assert(({ body }) => {
					expectTypeOf(body).toEqualTypeOf<Sent<string>>();
				});
		});
	});

	it("T-13: a schema with the type z.ZodType<User> for the whole message gives User", () => {
		const UserSchema: z.ZodType<User> = z.object({ id: z.number(), name: z.string() });
		const Answer: z.ZodType<{ code: 200; body: User }> = z.object({ code: z.literal(200), body: UserSchema });
		uses((test) => {
			for (const hook of [test.use(looseWs).onMessage("a"), test.use(ws).onMessage("order")]) {
				hook.validate(UserSchema).assert((user) => {
					expectTypeOf(user).toEqualTypeOf<User>();
				});
			}
			test
				.use(api)
				.onResponse("user")
				.validate(Answer)
				.assert(({ body }) => {
					expectTypeOf(body).toEqualTypeOf<User>();
				});
			const answer = test.use(looseApi).onResponse("user").validate(Answer);
			answer.assert(({ body }) => {
				expectTypeOf(body).toEqualTypeOf<User>();
			});
			// @ts-expect-error no such field
			answer.assert(({ body }) => body.nmae === "a");
			const checked = <T>(schema: z.ZodType<T>) => test.use(looseApi).onResponse("a").validate(schema);
			checked(Answer).assert(({ body }) => body.name === "ann");
		});
	});

	it("T-13: a schema that converts the whole message leaves the type", () => {
		uses((test) => {
			const Prepared = z.preprocess((given) => given, z.object({ total: z.number() }));
			for (const schema of [z.coerce.date(), z.coerce.number(), Prepared]) {
				test
					.use(ws)
					.onMessage("order")
					.validate(schema)
					.assert((order) => {
						expectTypeOf(order).toEqualTypeOf<Order>();
					});
			}
		});
	});

	it("T-04, T-14: a field with the type z.ZodType<User> gives User, a deeper one needs its input as well", () => {
		type Tree = { v: number; kids: Tree[] };
		const OnlyOutput: z.ZodType<User> = z.object({ id: z.number(), name: z.string() });
		const Both: z.ZodType<User, User> = z.object({ id: z.number(), name: z.string() });
		const TreeSchema: z.ZodType<Tree, Tree> = z.lazy(() => z.object({ v: z.number(), kids: z.array(TreeSchema) }));
		uses((test) => {
			test
				.use(looseApi)
				.onResponse("a")
				.validate(z.object({ body: OnlyOutput }))
				.assert(({ body }) => {
					expectTypeOf(body).toEqualTypeOf<User>();
				});
			test
				.use(looseApi)
				.onResponse("a")
				.validate(z.object({ body: z.array(OnlyOutput) }))
				.assert(({ body }) => {
					expectTypeOf(body).toEqualTypeOf<unknown[]>();
				});
			test
				.use(looseApi)
				.onResponse("a")
				.validate(z.object({ body: z.coerce.number().optional() }))
				.assert(({ body }) => {
					expectTypeOf(body).toEqualTypeOf<unknown>();
				});
			test
				.use(looseApi)
				.onResponse("a")
				.validate(z.object({ body: Both }))
				.assert(({ body }) => {
					expectTypeOf(body).toEqualTypeOf<User>();
				});
			test
				.use(looseApi)
				.onResponse("a")
				.validate(z.object({ body: TreeSchema }))
				.assert(({ body }) => body.kids[0]?.kids[0]?.v === 1);
			const listOf = <T>(item: z.ZodType<T, T>) =>
				test
					.use(looseApi)
					.onResponse("a")
					.validate(z.object({ body: z.array(item) }));
			listOf(Both).assert(({ body }) => body.map(({ name }) => name).includes("ann"));
		});
	});
});

describe("wrong uses after validate(schema)", () => {
	it("T-05: nothing is converted or filled in", () => {
		uses((test) => {
			const answer = test.use(looseApi).onResponse("a").validate(Converts);
			// @ts-expect-error day is the text that was sent
			answer.assert(({ body }) => body.day.getTime() > 0);
			// @ts-expect-error a date of z.coerce is not known
			answer.assert(({ body }) => body.coerced.getTime() > 0);
			// @ts-expect-error the default is not filled in
			answer.assert(({ body }) => body.currency.length === 3);
			const isId = (_id: string & z.core.$brand<"Id">) => true;
			answer.assert(({ body }) => isId(body.id));
			// @ts-expect-error a value of another field has no brand
			answer.assert(({ body }) => isId(body.length));
		});
	});

	it("T-05: what the schema does not name is not in the type", () => {
		uses((test) => {
			const answer = test.use(looseApi).onResponse("a").validate(Converts);
			// @ts-expect-error not in the schema
			answer.assert(({ body }) => body.nmae === 1);
			const code = test
				.use(api)
				.onResponse("user")
				.validate(z.object({ code: z.literal(200) }));
			// @ts-expect-error only the service knows it
			code.assert(({ body }) => body.id === 1);
			const part = test.use(ws).onMessage("order").validate(Part);
			// @ts-expect-error the same for a message
			part.assert("has a token", ({ token }) => token !== "");
		});
	});

	it("T-05: an object without parse() is no schema", () => {
		uses((test) => {
			const check = { check: () => true };
			// @ts-expect-error no schema
			test.use(looseApi).onResponse("a").validate(check);
			// @ts-expect-error no schema
			test.use(ws).onMessage("order").validate(check);
		});
	});
});

describe("what a server sends on after validate(schema)", () => {
	it("T-11: every message of the service, when the schema names the whole message", () => {
		uses((test) => {
			for (const hook of ordersOf(test)) {
				const isNew = hook.validate(Whole);
				isNew.proxy((order) => order);
				isNew.transform((order) => order);
				isNew.transform((order) => ({ ...order, status: "paid" })).proxy();
				isNew
					.proxy("pays", async (order) => ({ ...order, status: "paid" }))
					.assert((order) => {
						// The message of the service, with what the function says about it
						expectTypeOf(order).toExtend<Order>();
						expectTypeOf(order.status).toEqualTypeOf<"paid">();
						expectTypeOf(order.note).toEqualTypeOf<string | undefined>();
					})
					.transform((order) => ({ ...order, status: "new" }));
				// @ts-expect-error a status that the service does not have
				isNew.proxy((order) => ({ ...order, status: "gone" }));
				// @ts-expect-error the same
				isNew.transform((order) => ({ ...order, status: "gone" }));
			}
			const request = test.use(http).onRequest("buy", POST).validate(Request);
			request.proxy((given) => given);
			request
				.proxy((given) => ({ ...given, body: { ...given.body, status: "paid" } }))
				.assert(({ body }) => {
					expectTypeOf(body.status).toEqualTypeOf<"paid">();
				});
			request.transform((given) => ({ ...given, body: { ...given.body, status: "paid" } })).proxy();
			// @ts-expect-error a status that the service does not have
			request.proxy((given) => ({ ...given, body: { ...given.body, status: "gone" } }));
			// The schema of the component
			test
				.use(ws)
				.onMessage("order")
				.validate()
				.proxy((order) => ({ ...order, status: "paid" }));
		});
	});

	it("T-11: a schema for a part gives no whole message to the function", () => {
		uses((test) => {
			for (const hook of ordersOf(test)) {
				const part = hook.validate(Part);
				// @ts-expect-error id and token would be lost
				part.proxy((order) => ({ status: order.status }));
				// @ts-expect-error they are there, but the type does not know it
				part.proxy((order) => order);
				// @ts-expect-error the same
				part.proxy((order) => ({ ...order, status: "paid" as const }));
				// @ts-expect-error the same for transform()
				part.transform((order) => ({ ...order }));
			}
			const request = test.use(http).onRequest("buy", POST).validate(PartOfRequest);
			// @ts-expect-error method and path would be lost
			request.proxy(({ body }) => ({ body }));
			// @ts-expect-error the same for transform()
			request.transform(({ body }) => ({ body }));
			const loose = test.use(looseHttp).onRequest("buy", POST).validate(PartOfRequest);
			// @ts-expect-error without a service a request has a method and a path as well
			loose.proxy((given) => given);
			const Coerced = z.object({ id: z.coerce.string(), status: z.literal("new"), token: z.string() });
			const coerced = test.use(ws).onMessage("order").validate(Coerced);
			// @ts-expect-error nobody knows what the id was before
			coerced.proxy((order) => order);
		});
	});

	it("T-11: proxy() without a function changes nothing, so the type stays", () => {
		uses((test) => {
			for (const checked of [
				test.use(ws).onMessage("order").validate(Part).proxy(),
				test.use(tcp).onMessage("order").validate(Part).proxy(),
			]) {
				checked.assert((order) => {
					expectTypeOf(order).toEqualTypeOf<{ status: "new" }>();
				});
			}
			test
				.use(http)
				.onRequest("buy", POST)
				.validate(PartOfRequest)
				.proxy()
				.assert((request) => {
					expectTypeOf(request).toEqualTypeOf<{ body: { status: "new" } }>();
				});
			// A function that may be missing, as before
			const change = undefined as ((order: Order) => Order) | undefined;
			test.use(ws).onMessage("order").proxy(change);
		});
	});

	it("T-11: a text for proxy() changes nothing either", () => {
		const Id = z.object({ id: z.number() });
		uses((test) => {
			for (const checked of [
				test.use(ws).onMessage("order").validate(Part).proxy("goes on"),
				test.use(tcp).onMessage("order").validate(Part).proxy("goes on"),
			]) {
				checked.assert((order) => {
					expectTypeOf(order).toEqualTypeOf<{ status: "new" }>();
				});
			}
			const loose = test.use(looseWs).onMessage("a").validate(Id).proxy("goes on");
			loose.assert(({ id }) => id > 0);
			const request = test.use(looseHttp).onRequest("a", POST).validate(PartOfRequest).proxy("goes on");
			request.assert((message) => {
				expectTypeOf(message).toEqualTypeOf<{ body: { status: "new" } }>();
			});
			const response = test
				.use(http)
				.onResponse("buy", POST)
				.validate(z.object({ code: z.literal(404) }));
			response.proxy("goes on").assert(({ code }) => {
				expectTypeOf(code).toEqualTypeOf<404>();
			});
		});
	});

	it("T-11: proxy() in a helper over a hook of any message", () => {
		const adds = <T extends { id: string }>(hook: AsyncServerHookBuilder<T>, change: (message: T) => T) => {
			const isRight = (message: T) => message.id !== "";
			hook.proxy((message) => ({ ...message, extra: 1 })).assert((message) => message.id !== "" && message.extra === 1);
			hook.proxy(change).assert(isRight);
			return hook.proxy("goes on").assert(isRight);
		};
		const describes = (hook: AsyncServerHookBuilder<Order>, text: string) => hook.proxy(text);
		uses((test) => {
			adds(test.use(ws).onMessage("order"), (order) => order);
			describes(test.use(ws).onMessage("order"), "goes on").assert(({ token }) => token !== "");
		});
	});

	it("T-11: after proxy(fn) of a Server the next function gets what goes on, as in an AsyncServer", () => {
		const Id = z.object({ id: z.number() });
		const Sent = z.object({ method: z.literal("POST"), path: z.string(), body: Id });
		const Got = z.object({ code: z.literal(200), body: Id });
		const Bought = z.object({ code: z.literal(200), body: z.object({ ok: z.boolean() }) });
		uses((test) => {
			// Without a service: the type of the schema, and what the function adds
			const loose = test.use(looseHttp);
			loose
				.onRequest("a", POST)
				.validate(Sent)
				.proxy((request) => request)
				.assert(({ body }) => body.id > 0);
			loose
				.onResponse("a", POST)
				.validate(Got)
				.proxy("as it is", async (response) => response)
				.assert(({ body, code }) => {
					expectTypeOf(code).toEqualTypeOf<200>();
					return body.id > 0;
				});
			loose
				.onRequest("a", POST)
				.proxy((request) => ({ ...request, body: { added: 1 } }))
				.assert(({ body }) => body.added === 1);
			// With a service: the code that the schema has found, or that the function writes
			const buy = test.use(http).onResponse("buy", POST);
			buy
				.validate(Bought)
				.proxy((response) => response)
				.assert(({ body }) => body.ok);
			buy.proxy(() => ({ code: 200, body: { ok: true } })).assert(({ body }) => body.ok);
			buy
				.proxy((response) => response)
				.assert((response) => (response.code === 200 ? response.body.ok : response.body.error === ""));
			// @ts-expect-error this code has another body
			buy.proxy(() => ({ code: 404, body: { ok: true } }));
			// @ts-expect-error the service has no such code
			buy.proxy(() => ({ code: 500, body: { error: "" } }));
			// @ts-expect-error no such field
			buy.proxy((response) => response).assert(({ body }) => body.nmae);
			const request = test.use(http).onRequest("buy", POST);
			request
				.proxy((given) => ({ ...given, body: { ...given.body, status: "paid" } }))
				.assert(({ body }) => body.status === "paid");
			// @ts-expect-error the service has no such status
			request.proxy((given) => ({ ...given, body: { ...given.body, status: "gone" } }));
			// @ts-expect-error a request without a body
			request.proxy(({ method, path }) => ({ method, path }));
			const change = undefined as ((order: { code: 200; body: { ok: boolean } }) => typeof order) | undefined;
			buy.validate(Bought).proxy(change);
		});
	});

	it("T-11: with a schema for a part one hook checks, and another one changes the message", () => {
		uses((test) => {
			const [web, mock] = [test.use(ws), test.use(http)];
			web.onMessage("order").validate(Part);
			web.onMessage("order").proxy((order) => ({ ...order, status: "paid" }));
			mock.onRequest("buy", POST).validate(PartOfRequest);
			mock.onRequest("buy", POST).proxy((given) => ({ ...given, body: { ...given.body, status: "paid" } }));
		});
	});

	it("T-11: without a service it may send everything", () => {
		uses((test) => {
			test
				.use(looseWs)
				.onMessage("order")
				.validate(Part)
				.proxy((order) => ({ ...order, x: 1 }))
				.assert(() => true);
			const Loose = z.object({ method: z.string(), path: z.string(), body: Part });
			test
				.use(looseHttp)
				.onRequest("buy", POST)
				.validate(Loose)
				.proxy((given) => ({ ...given, body: { ...given.body, x: 1 } }));
		});
	});

	it("T-11: a helper takes the hook of a message with more fields, also after proxy()", () => {
		const hasId = (hook: AsyncServerHookBuilder<{ id: string }>) => hook.assert(({ id }) => id !== "");
		uses((test) => {
			hasId(test.use(ws).onMessage("order"));
			hasId(test.use(ws).onMessage("order").validate(Whole));
			hasId(
				test
					.use(ws)
					.onMessage("order")
					.proxy((order) => order)
			).proxy();
			// @ts-expect-error a message without the field
			hasId(test.use(ws).onMessage("ping"));
		});
	});
});

describe("a conversion on purpose", () => {
	it("T-06: has the type of what the schema returns", () => {
		const Body = Converts.shape.body;
		uses((test) => {
			test
				.use(looseApi)
				.onResponse("a")
				.transform((response) => Converts.parse(response))
				.assert(({ body }) => {
					expectTypeOf(body.day).toEqualTypeOf<Date>();
					expectTypeOf(body.currency).toEqualTypeOf<string>();
				});
			test
				.use(looseHttp)
				.onRequest("a", POST)
				.mockResponse(({ body }) => ({ code: 200, body: { year: Body.parse(body).day.getFullYear() } }));
			const Payload = z.object({ id: z.string(), total: z.number(), currency: z.string().default("USD") });
			test
				.use(queue)
				.waitMessage("orders")
				.transform((message) => ({ ...message, payload: Payload.parse(message.payload) }))
				.assert(({ topic, payload }) => {
					expectTypeOf(topic).toEqualTypeOf<"orders">();
					expectTypeOf(payload.currency).toEqualTypeOf<string>();
				});
		});
	});
});
