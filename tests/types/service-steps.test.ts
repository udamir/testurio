/**
 * The steps of a service: transform() and mockEvent() of a server, the context of a connection, annotations.
 * The compiler checks this, here against the sources and in tests/packages against the built packages.
 */

import { type GrpcConnectionContext, GrpcStreamProtocol } from "@testurio/protocol-grpc";
import { type TcpConnectionContext, TcpProtocol } from "@testurio/protocol-tcp";
import { WebSocketProtocol, type WsConnectionContext } from "@testurio/protocol-ws";
import {
	AsyncClient,
	AsyncServer,
	type AsyncServerHookBuilder,
	type AsyncServerOptions,
	Client,
	HttpProtocol,
	type IAsyncProtocol,
	type ProtocolContext,
	type ProxyTarget,
	Server,
	type SyncClientHookBuilder,
	type SyncServerHookBuilder,
	type TestCaseBuilder,
} from "testurio";
import { describe, expectTypeOf, it } from "vitest";
import { z } from "zod";

type Order = { id: string; status: "new" | "paid"; note?: string };
interface Up {
	ping: { seq: number };
	order: Order;
	text: string;
}
interface Down {
	pong: { seq: number };
	note: { text: string };
	ack: undefined;
}
type Chat = {
	clientMessages: { [K in keyof Up]: Up[K] };
	serverMessages: { [K in keyof Down]: Down[K] };
};
interface Api {
	save: {
		request: { method: "POST"; path: "/orders"; body: Order };
		response: { code: 201; body: { id: string } } | { code: 409 };
	};
}

const at = { host: "localhost", port: 1 };
const save = { method: "POST", path: "/orders" } as const;
const New = z.object({ id: z.string(), status: z.literal("new") });
const OnlyId = z.object({ id: z.string() });

class ShopStream extends GrpcStreamProtocol<Chat> {}

const ws = new AsyncServer("ws", { protocol: new WebSocketProtocol<Chat>(), listenAddress: at, targetAddress: at });
const tcp = new AsyncServer("tcp", { protocol: new TcpProtocol<Chat>(), listenAddress: at, targetAddress: at });
const stream = new AsyncServer("stream", { protocol: new ShopStream({ protoPath: "" }), listenAddress: at });
const loose = new AsyncServer("loose", { protocol: new WebSocketProtocol(), listenAddress: at });
const http = new Server("http", { protocol: new HttpProtocol<Api>(), listenAddress: at, targetAddress: at });
const looseHttp = new Server("looseHttp", { protocol: new HttpProtocol(), listenAddress: at });
const wsClient = new AsyncClient("wsClient", { protocol: new WebSocketProtocol<Chat>(), targetAddress: at });
const api = new Client("api", { protocol: new HttpProtocol<Api>(), targetAddress: at });
const schema = {
	clientMessages: { ping: z.object({ seq: z.number() }) },
	serverMessages: { pong: z.object({ seq: z.number() }) },
};
const bySchema = new AsyncServer("bySchema", { protocol: new WebSocketProtocol({ schema }), listenAddress: at });

/** Never called: only the types count */
const uses = (_body: (test: TestCaseBuilder) => void) => {};

describe("transform() of a server", () => {
	it("T-01: refuses a result that is not the message", () => {
		uses((test) => {
			const [web, line, flow, mock] = [test.use(ws), test.use(tcp), test.use(stream), test.use(http)];
			// @ts-expect-error no return, to the backend
			web.onMessage("ping").transform((ping) => {
				ping.seq = 0;
			});
			// @ts-expect-error no return, to the client
			web.onEvent("pong").transform((pong) => {
				pong.seq = 0;
			});
			// @ts-expect-error a block without return
			line.onMessage("ping").transform("zero", () => {});
			// @ts-expect-error a wait
			line.waitMessage("ping").transform(() => {});
			// @ts-expect-error async, without a result
			flow.onMessage("ping").transform(async () => {});
			// @ts-expect-error a misspelled field
			web.onMessage("ping").transform(() => ({ sq: 1 }));
			// @ts-expect-error async, a misspelled field
			flow.onEvent("pong").transform(async () => ({ sq: 1 }));
			// @ts-expect-error a value of the message
			line.onMessage("ping").transform(({ seq }) => seq);
			// @ts-expect-error a wrong type of a field
			web.onMessage("ping").transform((ping) => ({ ...ping, seq: "1" }));
			// @ts-expect-error one branch gives nothing
			web.onMessage("ping").transform((ping) => (ping.seq > 1 ? ping : undefined));

			const [request, response] = [mock.onRequest("save", save), mock.onResponse("save", save)];
			// @ts-expect-error HTTP, no return
			request.transform(() => {});
			// @ts-expect-error HTTP, a misspelled field
			request.transform((given) => ({ ...given, body: { naem: "x" } }));
			// @ts-expect-error HTTP, a code that the service does not have
			response.transform((given) => ({ ...given, code: 500 }));
			// @ts-expect-error HTTP, a text
			request.transform(() => "text");
		});
	});

	it("T-02: takes the message in every way to write it", () => {
		uses((test) => {
			const [web, line, flow, mock] = [test.use(ws), test.use(tcp), test.use(stream), test.use(http)];
			web.onMessage("ping").transform((ping) => ping);
			const zero = web.onMessage("ping").transform((ping) => ({ ...ping, seq: 0 }));
			zero.assert(({ seq }) => seq === 0).mockEvent("pong", (ping) => ping);
			flow.onMessage("ping").transform("zero", async (ping) => ({ ...ping, seq: 0 }));
			line
				.onEvent("pong")
				.transform(({ seq }) => ({ seq: seq + 1 }))
				.proxy();
			web.onMessage("order").transform((order) => ({ ...order, status: "paid" }));
			web.onMessage("order").transform(({ id }) => ({ id, status: "paid" }));
			web
				.onMessage("text")
				.transform((text) => text.trim())
				.mockEvent("note", (text) => ({ text }));
			web.onEvent("ack").transform(() => undefined);
			web.onEvent("ack").transform(() => {});

			const [request, response] = [mock.onRequest("save", save), mock.onResponse("save", save)];
			request.transform((given) => ({ ...given, body: { ...given.body, status: "paid" } })).proxy();
			request.transform((given) => given).mockResponse(({ body }) => ({ code: 201, body: { id: body.id } }));
			response.transform(async (answer) => (answer.code === 201 ? { ...answer, body: { id: "2" } } : answer));
		});
	});

	it("T-02: without a service it takes everything, and the next function gets what it returned", () => {
		uses((test) => {
			const changed = test
				.use(loose)
				.onMessage("any")
				.transform(() => ({ a: 1 }));
			changed.assert((message) => {
				expectTypeOf(message).toEqualTypeOf<{ a: number }>();
			});
			const request = test.use(looseHttp).onRequest("any", save);
			request.transform((given) => ({ ...given, body: { a: 1 } })).assert(({ body }) => body.a === 1);
		});
	});

	it("T-16: behind validate(schema) it may return everything that the service allows", () => {
		uses((test) => {
			const isNew = test.use(ws).onMessage("order").validate(New);
			isNew
				.transform((order) => ({ ...order, status: "paid" as const }))
				.assert((order) => order.status === "paid")
				.mockEvent("note", ({ status }) => ({ text: status }));
			// The type is still that of the service, so a second one may change it back
			isNew.transform((): Order => ({ id: "1", status: "paid" })).transform((order) => ({ ...order, status: "new" }));
			const inStream = test.use(stream).waitMessage("order").validate(New);
			inStream.transform("pay", async ({ id }) => ({ id, status: "paid", note: "by card" }));
			const inTcp = test.use(tcp).onMessage("order").validate(New);
			inTcp.transform((order) => ({ ...order, status: "paid" }));

			const valid = z.object({ method: z.literal("POST"), path: z.literal("/orders"), body: New });
			const request = test.use(http).onRequest("save", save).validate(valid);
			request.transform((given) => ({ ...given, body: { ...given.body, status: "paid" as const } })).proxy();
			const created = z.object({ code: z.literal(201), body: OnlyId });
			const response = test.use(http).onResponse("save", save).validate(created);
			response.transform(() => ({ code: 409 }));

			const inLoose = test.use(loose).onMessage("order").validate(New);
			inLoose.transform((order) => ({ ...order, status: "paid" as const })).assert(({ status }) => status === "paid");

			const partOf = test.use(ws).onMessage("order").validate(OnlyId);
			// @ts-expect-error the schema knows only a part of the message, the rest would be lost
			partOf.transform((order) => ({ ...order }));
			const partOfStream = test.use(stream).onMessage("order").validate(OnlyId);
			// @ts-expect-error the same in a gRPC stream
			partOfStream.transform(({ id }) => ({ id }));
			// @ts-expect-error a value that the service does not have
			inTcp.transform((order) => ({ ...order, status: "lost" as const }));
			// @ts-expect-error no return
			isNew.transform(() => {});
			const partOfRequest = test
				.use(http)
				.onRequest("save", save)
				.validate(z.object({ body: OnlyId }));
			// @ts-expect-error HTTP: method, path and the status of the order are missing
			partOfRequest.transform((given) => ({ ...given }));
		});
	});

	it("T-02: a client may change the message to anything, because nothing is sent on", () => {
		uses((test) => {
			const length = test
				.use(wsClient)
				.waitEvent("note")
				.transform(({ text }) => text.length);
			length.assert((value) => value === 1);
			const code = test
				.use(api)
				.onResponse("save")
				.transform((answer) => answer.code);
			code.assert((value) => value === 201);
		});
	});
});

describe("mockEvent()", () => {
	it("T-05: refuses a wrong name and wrong data", () => {
		uses((test) => {
			const [web, line, flow] = [test.use(ws), test.use(tcp), test.use(stream)];
			// @ts-expect-error no such event
			web.onMessage("ping").mockEvent("pongg", () => ({ seq: 1 }));
			// @ts-expect-error a message of the client
			line.onMessage("ping").mockEvent("ping", () => ({ seq: 1 }));
			// @ts-expect-error data of another event
			line.onMessage("ping").mockEvent("pong", () => ({ text: "" }));
			// @ts-expect-error async, a wrong type of a field
			web.waitMessage("ping").mockEvent("pong", "described", async () => ({ seq: "1" }));
			// @ts-expect-error no result
			web.onMessage("ping").mockEvent("pong", () => {});
			// @ts-expect-error the description stands behind the name
			web.onMessage("ping").mockEvent("described", "pong", () => ({ seq: 1 }));
			// @ts-expect-error nobody is there to get it
			web.waitDisconnect("a").mockEvent("pong", () => ({ seq: 1 }));
			// @ts-expect-error a subclass of a protocol
			flow.onMessage("ping").mockEvent("pongg", () => ({ seq: 1 }));
			const bySchemaHook = test.use(bySchema).onMessage("ping");
			// @ts-expect-error a schema
			bySchemaHook.mockEvent("pongg", () => ({ seq: 1 }));
			const checked = web.onMessage("order").validate(New);
			// @ts-expect-error behind a check with a schema
			checked.mockEvent("pong", ({ id }) => ({ id }));
			const changed = web.onMessage("ping").transform((ping) => ping);
			// @ts-expect-error behind a transform
			changed.mockEvent("pong", () => ({ id: "" }));
		});
	});

	it("T-06: takes the events of the service", () => {
		uses((test) => {
			const [web, line] = [test.use(ws), test.use(tcp)];
			web.onMessage("ping").mockEvent("pong", ({ seq }) => ({ seq }));
			line.onMessage("ping").mockEvent("pong", "described", async ({ seq }) => ({ seq }));
			test
				.use(stream)
				.waitMessage("text")
				.mockEvent("note", (text) => ({ text }));
			const checked = test.use(bySchema).onMessage("ping").validate(schema.clientMessages.ping);
			checked.mockEvent("pong", (ping) => ping);
			web
				.onMessage("order")
				.validate(New)
				.mockEvent("note", ({ status }) => ({ text: status }));
			web.onMessage("ping").mockEvent("ack", () => {});
			const linked = web.onMessage("ping").link("a").delay(1);
			linked.mockEvent("pong", ({ seq }) => ({ seq })).mockEvent("ack", () => undefined);
			test
				.use(loose)
				.onMessage("any")
				.mockEvent("what", () => ({ b: 1 }));
			test
				.use(loose)
				.onMessage("any")
				.mockEvent("what", "described", async () => 1);
		});
	});
});

describe("context of a connection", () => {
	const route = (isLocal: boolean) => ({ host: "localhost", port: isLocal ? 1 : 2 });

	it("T-07: has the type of the protocol, without a cast", () => {
		uses((test) => {
			const [web, line, flow] = [test.use(ws), test.use(tcp), test.use(stream)];
			web.onConnection("a", { matcher: ({ path, headers }) => path === "/a" && headers.a === "1" });
			line.onConnection("a", { matcher: (context) => context.certificate?.subject.CN === "a" });
			flow.waitConnection("a", { matcher: ({ metadata }) => metadata["client-id"] === "a", strictOrder: true });
			const connected = web.waitConnection("a").assert((context) => context.path === "/a");
			connected.transform((context) => context.path).assert((path) => path.length > 0);
			line.waitConnection("a").assert("local", ({ remoteAddress }) => remoteAddress === "::1");
			flow.waitConnection("a").assert((context) => {
				expectTypeOf(context).toEqualTypeOf<GrpcConnectionContext>();
			});
			web.waitConnection("a").mockEvent("pong", () => ({ seq: 1 }));

			// @ts-expect-error a misspelled field
			web.onConnection("a", { matcher: (context) => context.paht === "/a" });
			// @ts-expect-error a field of another protocol
			line.waitConnection("a", { matcher: (context) => context.path === "/a" });
			// @ts-expect-error in the check behind the wait
			flow.waitConnection("a").assert((context) => context.metdata.a === "1");
		});
	});

	it("T-07: targetAddress gets it as well", () => {
		new AsyncServer("typed", {
			protocol: new TcpProtocol(),
			listenAddress: at,
			targetAddress: (context) => route(context.remoteAddress === "::1"),
		});
		AsyncServer.create("created", {
			protocol: new WebSocketProtocol<Chat>(),
			listenAddress: at,
			targetAddress: async ({ query }) => route(query.local === "1"),
		});
		new AsyncServer("wrong", {
			protocol: new WebSocketProtocol(),
			listenAddress: at,
			// @ts-expect-error a misspelled field
			targetAddress: (context) => route(context.qurey.local === "1"),
		});
	});

	it("T-08: a cast and a parameter of the type unknown go on compiling", () => {
		const isLocal = (context: unknown) => (context as TcpConnectionContext).remoteAddress === "::1";
		const target: ProxyTarget = (context) => route(isLocal(context));
		new AsyncServer("cast", { protocol: new TcpProtocol(), listenAddress: at, targetAddress: target });
		new AsyncServer("own", { protocol: new TcpProtocol(), listenAddress: at, targetAddress: () => at });
		uses((test) => {
			test.use(tcp).onConnection("a", { matcher: isLocal });
			test.use(ws).onConnection("a", { matcher: (context) => (context as WsConnectionContext).path === "/a" });
			test.use(ws).waitConnection("a", { matcher: (context: { path: string }) => context.path === "/a" });
			const annotated: AsyncServerHookBuilder = test.use(ws).waitConnection("a");
			annotated.assert((context) => context !== undefined);
		});
	});

	it("T-08: a protocol that does not name it has unknown, and one that names it has its type", () => {
		expectTypeOf<ProtocolContext<IAsyncProtocol<Chat>>>().toBeUnknown();
		expectTypeOf<ProtocolContext<IAsyncProtocol<Chat, { a: 1 }>>>().toBeUnknown();
		expectTypeOf<ProtocolContext<IAsyncProtocol<Chat, unknown, { user: string }>>>().toEqualTypeOf<{ user: string }>();
		expectTypeOf<ProtocolContext<TcpProtocol<Chat>>>().toEqualTypeOf<TcpConnectionContext>();
		expectTypeOf<ProtocolContext<ShopStream>>().toEqualTypeOf<GrpcConnectionContext>();

		const own = <P extends IAsyncProtocol>(protocol: P) => new AsyncServer("own", { protocol, listenAddress: at });
		const typed: AsyncServerOptions<TcpProtocol<Chat>> = { protocol: new TcpProtocol(), listenAddress: at };
		const any: AsyncServerOptions = typed;
		const server = own(any.protocol);
		uses((test) => {
			test.use(server).onConnection("a", { matcher: (context) => context === undefined });
			// @ts-expect-error unknown has no fields
			test.use(server).onConnection("a", { matcher: (context) => context.path === "/a" });
		});
	});
});

describe("annotations", () => {
	it("T-12: with a service they do not change the type of a payload", () => {
		uses((test) => {
			const [web, line, flow] = [test.use(ws), test.use(tcp), test.use(stream)];
			const client = test.use(wsClient);
			// @ts-expect-error a wrong field
			web.onMessage("ping", { matcher: (ping: { text: string }) => ping.text === "a" });
			// @ts-expect-error a field too many
			line.waitMessage("ping", { matcher: (ping: { seq: number; at: string }) => ping.at === "" });
			// @ts-expect-error a wrong type of a field
			flow.waitEvent("pong", { matcher: (pong: { seq: string }) => pong.seq === "1" });
			// @ts-expect-error a client, a wrong field
			client.onEvent("pong", { matcher: (pong: { text: string }) => pong.text === "a" });
			// @ts-expect-error a client, a field too many
			client.waitEvent("pong", { matcher: (pong: { seq: number; at: string }) => pong.at === "" });

			const typed = web.onMessage<"ping", { text: string }>("ping");
			// @ts-expect-error a type argument
			typed.assert(({ text }) => text === "a");
			const fromBackend = line.onEvent<"pong", { text: string }>("pong");
			// @ts-expect-error a type argument, an event
			fromBackend.assert(({ text }) => text === "a");
			const atClient = client.waitEvent<"pong", { text: string }>("pong");
			// @ts-expect-error a type argument, a client
			atClient.assert(({ text }) => text === "a");
			const answer = test.use(api).onResponse<"save", { body: { nmae: string } }>("save");
			// @ts-expect-error a type argument, a response
			answer.assert(({ body }) => body.nmae === "a");

			// @ts-expect-error the type of a variable
			const claimed: SyncClientHookBuilder<{ foo: 1 }> = test.use(api).waitResponse("save");
			void claimed;
			// @ts-expect-error the type of a variable, a message
			const message: AsyncServerHookBuilder<{ foo: 1 }> = web.waitMessage("ping");
			void message;
		});
	});

	it("T-12: a looser one is right, and the next function gets the whole message", () => {
		uses((test) => {
			const isFirst = ({ seq }: { seq: unknown }) => seq === 1;
			const ping = test.use(ws).onMessage("ping", { matcher: isFirst });
			expectTypeOf(ping).toEqualTypeOf(test.use(ws).onMessage("ping"));
			const isNew = ({ status }: { status: string }) => status === "new";
			const order = test.use(tcp).waitMessage("order", { matcher: isNew, strictOrder: true });
			order.assert(({ id, note }) => id === note);
			const pong = test.use(wsClient).waitEvent("pong", { matcher: isFirst });
			pong.assert(({ seq }) => seq === 1);
		});
	});

	it("T-12: without a service they give the type", () => {
		const client = new AsyncClient("looseClient", { protocol: new TcpProtocol(), targetAddress: at });
		const looseApi = new Client("looseApi", { protocol: new HttpProtocol(), targetAddress: at });
		const isOne = (message: { a: number }) => message.a === 1;
		uses((test) => {
			const [web, line] = [test.use(loose), test.use(client)];
			web.onMessage("any", { matcher: isOne }).assert(({ a }) => a === 1);
			web.waitMessage("any", { matcher: isOne }).assert(({ a }) => a === 1);
			web.waitEvent("any", { matcher: isOne }).assert(({ a }) => a === 1);
			web.onEvent<"any", { a: number }>("any").assert(({ a }) => a === 1);
			line.onEvent("any", { matcher: isOne }).assert(({ a }) => a === 1);
			line.waitEvent<"any", { a: number }>("any").assert(({ a }) => a === 1);
			const answer = test.use(looseApi).onResponse<"any", { code: 200; body: { a: number } }>("any");
			answer.assert(({ body }) => body.a === 1);
			const waited = test.use(looseApi).waitResponse<"any", { code: 200; body: { a: number } }>("any");
			waited.assert(({ body }) => body.a === 1);
			web.onMessage("any").assert((message) => {
				expectTypeOf(message).toBeUnknown();
			});
			web.onMessage("any", { matcher: (message) => message === 1 }).assert((message) => {
				expectTypeOf(message).toBeUnknown();
			});
		});
	});
});

describe("helpers of users with the types of the builders", () => {
	const addTen = (hook: AsyncServerHookBuilder<{ seq: number }>) =>
		hook.transform(({ seq }) => ({ seq: seq + 10 })).mockEvent("pong", ({ seq }) => ({ seq }));
	const check = (hook: AsyncServerHookBuilder<z.infer<typeof New>>) => hook.assert(({ status }) => status === "new");
	const checkSave = (hook: SyncServerHookBuilder<Api["save"]["request"]>) => hook.assert(({ body }) => body.id === "1");

	it("T-06: take the hooks of a service, also behind validate(schema) and transform()", () => {
		uses((test) => {
			addTen(test.use(ws).onMessage("ping"));
			addTen(
				test
					.use(tcp)
					.onMessage("ping")
					.transform((ping) => ping)
			);
			addTen(test.use(bySchema).waitMessage("ping"));
			check(test.use(ws).onMessage("order").validate(New));
			check(test.use(stream).onMessage("order").validate(New));
			checkSave(test.use(http).onRequest("save", save));
			checkSave(
				test
					.use(http)
					.onRequest("save", save)
					.transform((request) => request)
			);
		});
	});

	it("T-12: take the hooks of messages that have more fields", () => {
		const hasId = (hook: AsyncServerHookBuilder<{ id: string }>) => hook.assert(({ id }) => id !== "");
		uses((test) => {
			hasId(test.use(ws).onMessage("order")).proxy();
			hasId(test.use(tcp).waitMessage("order").validate(New));
			// @ts-expect-error a message without the field
			hasId(test.use(ws).onMessage("ping"));
		});
	});

	it("T-12: may be for several messages, or for every protocol with a service", () => {
		uses((test) => {
			const watch = <K extends "ping" | "order">(name: K, matcher: (message: Up[K]) => boolean) =>
				test.use(ws).waitMessage(name, { matcher });
			watch("ping", ({ seq }) => seq === 1).assert(({ seq }) => seq === 1);
			const last = <P extends TcpProtocol<Chat>>(client: AsyncClient<P>) =>
				test.use(client).waitEvent("pong", { matcher: ({ seq }: { seq: number }) => seq === 9 });
			last(new AsyncClient("tcpClient", { protocol: new TcpProtocol<Chat>(), targetAddress: at }));
		});
	});
});

interface Guarded {
	list: {
		request: { method: "GET"; path: "/users"; headers: { authorization: string } };
		response: { code: 200; headers: { etag: string }; body: { id: number }[] };
	};
	get: {
		request: { method: "GET"; path: "/users/{id}"; headers: { authorization: string; "x-tenant"?: string } };
		response: { code: 200; headers?: { etag: string }; body: { id: number } };
	};
	save: {
		request: { method: "POST"; path: "/users"; headers?: { "x-id": string }; body: FormData };
		response: { code: 201 } | { code: 409; headers: { "retry-after": string } };
	};
}

describe("headers of a message that a proxy changes", () => {
	const guarded = new Server("guarded", {
		protocol: new HttpProtocol<Guarded>(),
		listenAddress: at,
		targetAddress: at,
	});
	const get = { method: "GET", path: "/users/{id}" } as const;
	const save = { method: "POST", path: "/users" } as const;

	it("T-04: a request may go on as it came, with one more header", () => {
		uses((test) => {
			const proxy = test.use(guarded);
			const list = { method: "GET", path: "/users" } as const;
			proxy.onRequest("list", list).transform((r) => ({ ...r, headers: { ...r.headers, "x-trace-id": "1" } }));
			proxy.onRequest("list", list).transform(async (r) => ({ ...r, headers: { ...r.headers, authorization: "b" } }));
			proxy.waitRequest("get", get).transform("adds", (r) => ({ ...r, headers: { ...r.headers, "x-tenant": "1" } }));
			proxy.onRequest("save", save).transform((r) => ({ ...r, headers: { ...r.headers, "x-trace-id": "1" } }));
			proxy.onRequest("save", save).transform((r) => ({ ...r, headers: { ...r.headers }, body: new FormData() }));

			proxy.onRequest("list", list).proxy((r) => ({ ...r, headers: { ...r.headers, "x-trace-id": "1" } }));
			proxy.onRequest("get", get).proxy("adds", async (r) => ({ ...r, headers: { ...r.headers, "x-tenant": "1" } }));
			proxy.onRequest("save", save).proxy((r) => ({ ...r, headers: { ...r.headers }, body: new FormData() }));
		});
	});

	it("T-04: a response may go on as it came, with one more header", () => {
		uses((test) => {
			const proxy = test.use(guarded);
			const list = { method: "GET", path: "/users" } as const;
			proxy.onResponse("list", list).transform((r) => ({ ...r, headers: { ...r.headers, "x-trace-id": "1" } }));
			proxy.onResponse("get", get).transform((r) => ({ ...r, headers: { ...r.headers, "x-trace-id": "1" } }));
			proxy.onResponse("get", get).proxy((r) => ({ ...r, headers: { ...r.headers, "x-trace-id": "1" } }));
			// @ts-expect-error a header that the service always has
			proxy.onResponse("list", list).transform((r) => ({ ...r, headers: { "x-trace-id": "1" } }));
		});
	});

	it("T-04: a header that nobody has checked may be missing, and its value has the type of the service", () => {
		uses((test) => {
			const hook = test.use(guarded).onRequest("get", get);
			hook.assert((r) => {
				expectTypeOf(r.headers?.authorization).toEqualTypeOf<string | undefined>();
				// @ts-expect-error the headers may be missing
				return r.headers.authorization !== "";
			});
			// @ts-expect-error a header with a wrong value
			hook.transform((r) => ({ ...r, headers: { ...r.headers, authorization: 5 } }));
			// @ts-expect-error a value that no header has
			hook.transform((r) => ({ ...r, headers: { ...r.headers, "x-trace-id": { a: 1 } } }));
			// @ts-expect-error a wrong method
			hook.transform((r) => ({ ...r, method: "POST" as const, headers: { ...r.headers } }));
		});
	});

	it("T-04: a service made of a schema takes the same headers", () => {
		const schema = {
			list: {
				request: z.object({
					method: z.literal("GET"),
					path: z.literal("/users"),
					headers: z.object({ authorization: z.string() }).optional(),
				}),
				response: z.object({ code: z.literal(200), headers: z.object({ etag: z.string() }).optional() }),
			},
		};
		const server = new Server("s", { protocol: new HttpProtocol({ schema }), listenAddress: at, targetAddress: at });
		uses((test) => {
			const proxy = test.use(server);
			proxy.onRequest("list").transform((r) => ({ ...r, headers: { ...r.headers, "x-trace-id": "1" } }));
			proxy.onRequest("list").proxy((r) => ({ ...r, headers: { ...r.headers, "x-trace-id": "1" } }));
			proxy.onResponse("list").transform((r) => ({ ...r, headers: { ...r.headers, "x-trace-id": "1" } }));
		});
	});
});
