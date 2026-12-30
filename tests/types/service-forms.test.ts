/**
 * Which services the protocols take: interfaces, type literals and schemas. A service with a mistake is refused
 * where it is written, it does not turn the types off.
 */

import {
	createGrpcStreamProtocol,
	createGrpcUnaryProtocol,
	type DefaultGrpcUnaryOperations,
	type GrpcAnswer,
	type GrpcErrorAnswer,
	type GrpcOperation,
	type GrpcService,
	type GrpcServiceDefinition,
	type GrpcServiceOperation,
	GrpcStreamProtocol,
	type GrpcStreamServiceDefinition,
	GrpcUnaryProtocol,
	type GrpcUnaryProtocolOptions,
	type GrpcUnaryRequestOptions,
} from "@testurio/protocol-grpc";
import { createTcpProtocol, TcpProtocol, type TcpServiceDefinition } from "@testurio/protocol-tcp";
import { createWebSocketProtocol, WebSocketProtocol, type WsServiceDefinition } from "@testurio/protocol-ws";
import {
	AsyncClient,
	AsyncServer,
	Client,
	type HttpOperation,
	HttpProtocol,
	type HttpProtocolOptions,
	type HttpService,
	type InferAsyncMessages,
	type InferSyncService,
	type MessageService,
	Server,
	type SyncSchemaInput,
	type TestCaseBuilder,
} from "testurio";
import { describe, expectTypeOf, it } from "vitest";
import { z } from "zod";

interface Up {
	ping: { seq: number };
}
interface Down {
	pong: { seq: number };
}
/** Interfaces have no index signature */
interface ByName {
	clientMessages: Up;
	serverMessages: Down;
}
interface WsService extends WsServiceDefinition {
	clientMessages: { ping: { seq: number } };
	serverMessages: { pong: { seq: number } };
}
interface TcpService extends TcpServiceDefinition {
	clientMessages: { ping: { seq: number } };
	serverMessages: { pong: { seq: number } };
}
interface StreamService extends GrpcStreamServiceDefinition {
	clientMessages: { ping: { seq: number } };
	serverMessages: { pong: { seq: number } };
}
type Literal = { clientMessages: { ping: { seq: number } }; serverMessages: { pong: { seq: number } } };

const schema = {
	clientMessages: { ping: z.object({ seq: z.number() }) },
	serverMessages: { pong: z.object({ seq: z.number() }) },
};
const at = { host: "localhost", port: 1 };
const proto = { protoPath: "" };

/** Never called: only the types count */
const uses = (_body: (test: TestCaseBuilder) => void) => {};

describe("services of protocols with messages", () => {
	it("T-09: an interface with interfaces has all types", () => {
		const server = new AsyncServer("ws", { protocol: new WebSocketProtocol<ByName>(), listenAddress: at });
		const client = new AsyncClient("tcp", { protocol: new TcpProtocol<ByName>(), targetAddress: at });
		const stream = new AsyncServer("grpc", { protocol: new GrpcStreamProtocol<ByName>(proto), listenAddress: at });
		uses((test) => {
			test
				.use(server)
				.onMessage("ping")
				.assert((ping) => {
					expectTypeOf(ping).toEqualTypeOf<{ seq: number }>();
				})
				.mockEvent("pong", ({ seq }) => ({ seq }));
			test.use(client).sendMessage("ping", { seq: 1 });
			test
				.use(client)
				.waitEvent("pong")
				.assert(({ seq }) => seq === 1);
			test
				.use(stream)
				.waitMessage("ping", { matcher: ({ seq }) => seq === 1 })
				.transform((ping) => ping);

			// @ts-expect-error no such message
			test.use(server).onMessage("pingg");
			// @ts-expect-error a message of the server
			test.use(client).sendMessage("pong", { seq: 1 });
			// @ts-expect-error a wrong type
			test.use(client).sendMessage("ping", { seq: "1" });
			// @ts-expect-error no such event
			test.use(client).waitEvent("pongg");
			// @ts-expect-error wrong data
			test.use(stream).broadcast("pong", { sq: 1 });
		});
	});

	it("T-09: every form of a right service is taken", () => {
		new WebSocketProtocol<WsService>();
		new TcpProtocol<TcpService>();
		new GrpcStreamProtocol<StreamService>(proto);
		new WebSocketProtocol<Literal>();
		new TcpProtocol<InferAsyncMessages<typeof schema>>();
		new WebSocketProtocol({ schema });
		new TcpProtocol<typeof schema>({ schema });
		new GrpcStreamProtocol({ ...proto, schema });
		new WebSocketProtocol();
		// Nothing comes from the server
		// biome-ignore lint/complexity/noBannedTypes: the shortest way to write "none"
		new TcpProtocol<{ clientMessages: Up; serverMessages: {} }>();
		createWebSocketProtocol<ByName>();
		createTcpProtocol<ByName>({ timeout: 1 });
		createGrpcStreamProtocol<ByName>(proto);

		const wrapped = <S extends MessageService>() => new WebSocketProtocol<S>();
		const byDefinition = <S extends TcpServiceDefinition>() => new TcpProtocol<S>();
		expectTypeOf(wrapped<ByName>()).toEqualTypeOf<WebSocketProtocol<ByName>>();
		expectTypeOf(byDefinition<TcpService>()).toEqualTypeOf<TcpProtocol<TcpService>>();
	});

	it("T-10: a service with a mistake is refused where it is written", () => {
		// @ts-expect-error a misspelled part
		new WebSocketProtocol<{ clientMessages: Up; serverMesages: Down }>();
		// @ts-expect-error a missing part
		new TcpProtocol<{ clientMessages: Up }>();
		// @ts-expect-error a part that is not an object
		new GrpcStreamProtocol<{ clientMessages: Up; serverMessages: string }>(proto);
		// @ts-expect-error a service of HTTP
		new WebSocketProtocol<{ save: { request: { method: "POST"; path: "/" }; response: { code: 200 } } }>();
		// @ts-expect-error one part of the service in place of the service
		new TcpProtocol<Up>();
		// @ts-expect-error a part may be missing
		new WebSocketProtocol<{ clientMessages: Up; serverMessages?: Down }>();
		// @ts-expect-error a missing part
		createWebSocketProtocol<{ clientMessages: Up }>();
		// @ts-expect-error a missing part
		createTcpProtocol<{ serverMessages: Down }>();
		// @ts-expect-error a missing part
		createGrpcStreamProtocol<{ serverMessages: Down }>(proto);
		// @ts-expect-error an own function has to ask for a service as well
		const unknownService = <S>() => new WebSocketProtocol<S>();
		void unknownService;
	});
});

interface User {
	id: number;
	name: string;
}
interface UserApi {
	get: {
		request: { method: "GET"; path: "/users/{id}"; headers?: ApiHeaders; query?: Paging };
		response: { code: 200; headers: { etag: string }; body: User } | { code: 404 };
	};
	save: { request: { method: "POST" | "PUT"; path: "/users"; body: User }; response: { code: 201 | 409 } };
}
/** Interfaces do not fit the headers and the query of an HttpRequest, and are right here */
interface ApiHeaders {
	"x-id": string;
}
interface Paging {
	page?: number;
}
interface UserCalls {
	GetUser: { request: { payload: { id: number } }; response: { payload: User } };
	DeleteUser: { request: { payload: { id: number }; metadata: { token: string } }; response: { payload: object } };
}
const operation = {
	get: {
		request: z.object({ method: z.literal("GET"), path: z.literal("/") }),
		response: z.object({ code: z.literal(200), body: z.object({ id: z.number() }) }),
	},
};
const call = {
	GetUser: {
		request: z.object({ payload: z.object({ id: z.number() }) }),
		response: z.object({ payload: z.object({ name: z.string() }) }),
	},
};
type Get = { method: "GET"; path: "/" };

describe("services of protocols with operations", () => {
	it("T-11: every form of a right HTTP service is taken", () => {
		const client = new Client("api", { protocol: new HttpProtocol<UserApi>(), targetAddress: at });
		const server = new Server("mock", { protocol: new HttpProtocol<UserApi>(), listenAddress: at });
		uses((test) => {
			test.use(client).request("get", { method: "GET", path: "/users/1", headers: { "x-id": "1" } });
			const answer = test.use(client).onResponse("get");
			answer.assert((response) => response.code === 404 || response.body.name === "a");
			const hook = test.use(server).onRequest("save", { method: "POST", path: "/users" });
			hook.mockResponse(({ body }) => ({ code: body.id > 1 ? 201 : 409 }));
		});
		new HttpProtocol<{ get: UserApi["get"] }>();
		new HttpProtocol<UserApi & { ping: { request: Get; response: { code: 204 } } }>();
		new HttpProtocol<Record<string, HttpOperation>>();
		new HttpProtocol<InferSyncService<typeof operation>>();
		new HttpProtocol<typeof operation>({ schema: operation });
		new HttpProtocol({ schema: operation });
		// One part of a schema
		new HttpProtocol({ schema: { get: { request: operation.get.request } } });
		new HttpProtocol<UserApi>({ schema: { get: { response: operation.get.response } } });
		new HttpProtocol();

		const wrapped = <S extends HttpService<S>>() => new HttpProtocol<S>();
		expectTypeOf(wrapped<UserApi>()).toEqualTypeOf<HttpProtocol<UserApi>>();
		const ofSchema = <S extends SyncSchemaInput & HttpService<S>>(options: HttpProtocolOptions<S>) =>
			new HttpProtocol<S>(options);
		expectTypeOf(ofSchema<typeof operation>({ schema: operation })).toEqualTypeOf<HttpProtocol<typeof operation>>();
	});

	it("T-11: every form of a right gRPC service is taken", () => {
		const client = new Client("calls", { protocol: new GrpcUnaryProtocol<UserCalls>(proto), targetAddress: at });
		uses((test) => {
			test.use(client).request("GetUser", { payload: { id: 1 } });
			const answer = test.use(client).onResponse("GetUser");
			answer.assert(({ payload }) => payload?.name === "a");
		});
		new GrpcUnaryProtocol<Record<string, GrpcServiceOperation>>(proto);
		new GrpcUnaryProtocol<InferSyncService<typeof call>>(proto);
		new GrpcUnaryProtocol({ ...proto, schema: call });
		new GrpcUnaryProtocol({ ...proto, schema: { GetUser: { response: call.GetUser.response } } });
		new GrpcUnaryProtocol(proto);
		new GrpcUnaryProtocol<DefaultGrpcUnaryOperations>(proto);
		// A request without a message, and a call that may fail
		type Answer = { payload: User } | GrpcErrorAnswer;
		new GrpcUnaryProtocol<{ Ping: { request: { payload?: object }; response: Answer } }>(proto);
		createGrpcUnaryProtocol<UserCalls>(proto);

		const wrapped = <S extends GrpcService<S>>() => new GrpcUnaryProtocol<S>(proto);
		expectTypeOf(wrapped<UserCalls>()).toEqualTypeOf<GrpcUnaryProtocol<UserCalls>>();
	});

	it("T-11: an HTTP operation with a mistake is refused where the service is given", () => {
		// @ts-expect-error status in place of code
		new HttpProtocol<{ get: { request: Get; response: { status: 200 } } }>();
		// @ts-expect-error a misspelled part
		new HttpProtocol<{ get: { request: Get; respons: { code: 200 } } }>();
		// @ts-expect-error no method
		new HttpProtocol<{ get: { request: { path: "/" }; response: { code: 200 } } }>();
		// @ts-expect-error no path
		new HttpProtocol<{ get: { request: { method: "GET"; url: "/" }; response: { code: 200 } } }>();
		// @ts-expect-error a code that is a text
		new HttpProtocol<{ get: { request: Get; response: { code: "200" } } }>();
		// @ts-expect-error one of several responses
		new HttpProtocol<{ get: { request: Get; response: { code: 200 } | { status: 404 } } }>();
		// @ts-expect-error one of several operations
		new HttpProtocol<UserApi & { ping: { request: Get; response: { statusCode: 204 } } }>();
		// @ts-expect-error messages in place of operations
		new HttpProtocol<ByName>();
		// @ts-expect-error an own function has to ask for a service as well
		const unknownService = <S>() => new HttpProtocol<S>();
		void unknownService;
	});

	it("T-11: a gRPC operation with a mistake is refused where the service is given", () => {
		// @ts-expect-error the message without payload
		new GrpcUnaryProtocol<{ GetUser: { request: { id: number }; response: { payload: User } } }>(proto);
		// @ts-expect-error a misspelled part
		new GrpcUnaryProtocol<{ GetUser: { request: { payload: User }; reponse: { payload: User } } }>(proto);
		// @ts-expect-error a response with the message in place of its payload
		new GrpcUnaryProtocol<{ GetUser: { request: { payload: User }; response: User } }>(proto);
		// @ts-expect-error a response that is no object
		new GrpcUnaryProtocol<{ GetUser: { request: { payload: User }; response: string } }>(proto);
		// @ts-expect-error a code that is a text
		new GrpcUnaryProtocol<{ GetUser: { request: { payload: User }; response: { code: "5" } } }>(proto);
		// @ts-expect-error one of several responses
		createGrpcUnaryProtocol<{ GetUser: { request: { payload: User }; response: { payload: User } | { status: 5 } } }>(
			proto
		);
		// @ts-expect-error one of several operations
		createGrpcUnaryProtocol<UserCalls & { Ping: { request: { payload: object } } }>(proto);
		// @ts-expect-error a service of HTTP
		new GrpcUnaryProtocol<UserApi>(proto);
	});

	it("a gRPC operation may have all parts that a call has", () => {
		interface Tenant {
			"x-tenant": string;
		}
		type Get = { payload: { id: number }; metadata: Tenant; timeout?: number };
		type Found = { payload: User; code?: 0; details?: string; metadata?: Tenant; trailers?: { cost: string } };
		interface Full {
			GetUser: { request: Get; response: Found | GrpcErrorAnswer };
			/** As the generator writes it: the metadata beside the messages */
			AddUser: { request: { payload: User }; response: { payload: User }; metadata: Tenant };
		}
		new GrpcUnaryProtocol<Full>(proto);
		createGrpcUnaryProtocol<Full>(proto);
		new GrpcUnaryProtocol<{ GetUser: GrpcOperation }>(proto);
		new GrpcUnaryProtocol<{ GetUser: { request: GrpcUnaryRequestOptions; response: GrpcAnswer } }>(proto);
		new GrpcUnaryProtocol<GrpcServiceDefinition>(proto);
		// Messages of any form, for example of a schema that passes other fields through
		type Loose = { payload: User; [other: string]: unknown };
		new GrpcUnaryProtocol<{ GetUser: { request: Loose; response: Loose } }>(proto);

		const client = new Client("full", { protocol: new GrpcUnaryProtocol<Full>(proto), targetAddress: at });
		uses((test) => {
			test.use(client).request("GetUser", { payload: { id: 1 }, metadata: { "x-tenant": "a" }, timeout: 50 });
			const answer = test.use(client).onResponse("GetUser");
			answer.assert(({ code, details }) => code === 0 || details === "no such user");
		});
		const unary = <S extends GrpcService<S>>(options: GrpcUnaryProtocolOptions<S>) => new GrpcUnaryProtocol<S>(options);
		expectTypeOf(unary<Full>(proto)).toEqualTypeOf<GrpcUnaryProtocol<Full>>();
	});

	it("a misspelled part of a gRPC operation is refused, also beside the right one", () => {
		type Get = { payload: User };
		// @ts-expect-error paylod
		new GrpcUnaryProtocol<{ GetUser: { request: { paylod: User }; response: Get } }>(proto);
		// @ts-expect-error paylod in the response
		new GrpcUnaryProtocol<{ GetUser: { request: Get; response: { paylod: User; code: 0 } } }>(proto);
		// @ts-expect-error metdata in the request
		new GrpcUnaryProtocol<{ GetUser: { request: Get & { metdata: { tenant: string } }; response: Get } }>(proto);
		// @ts-expect-error metdata in the response
		new GrpcUnaryProtocol<{ GetUser: { request: Get; response: Get & { metdata: { tenant: string } } } }>(proto);
		// @ts-expect-error detials
		new GrpcUnaryProtocol<{ GetUser: { request: Get; response: { code: 5; detials: string } } }>(proto);
		// @ts-expect-error an optional one
		new GrpcUnaryProtocol<{ GetUser: { request: { payload: User; timout?: number }; response: Get } }>(proto);
		// @ts-expect-error in one of several responses
		new GrpcUnaryProtocol<{ GetUser: { request: Get; response: Get | { code: 5; detials: string } } }>(proto);
		// @ts-expect-error in one of several operations
		createGrpcUnaryProtocol<UserCalls & { Ping: { request: Get; response: { payload: User; trailer: object } } }>(
			proto
		);
		interface Misspelled {
			GetUser: { request: Get; response: { paylod: User } };
		}
		// @ts-expect-error in a service made of interfaces
		new GrpcUnaryProtocol<Misspelled>(proto);
		// @ts-expect-error a part of the response has no meaning in a request
		new GrpcUnaryProtocol<{ GetUser: { request: { payload: User; code: 0 }; response: Get } }>(proto);
		// @ts-expect-error nor one of the request in a response
		new GrpcUnaryProtocol<{ GetUser: { request: Get; response: { payload: User; timeout: 5 } } }>(proto);
		// @ts-expect-error a field of its own belongs in the message
		new GrpcUnaryProtocol<{ GetUser: { request: Get; response: { payload: User; seenAt: string } } }>(proto);
	});
});
