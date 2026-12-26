/**
 * The option `strictOrder`: every wait step has it, no other step does. The compiler checks this, here against
 * the sources and in tests/packages against the built packages.
 */

import { KafkaAdapter } from "@testurio/adapter-kafka";
import { GrpcStreamProtocol, GrpcUnaryProtocol } from "@testurio/protocol-grpc";
import { TcpProtocol } from "@testurio/protocol-tcp";
import { WebSocketProtocol } from "@testurio/protocol-ws";
import {
	AsyncClient,
	AsyncServer,
	Client,
	type DisconnectReason,
	HttpProtocol,
	Server,
	Subscriber,
	type TestCaseBuilder,
} from "testurio";
import { describe, expectTypeOf, it } from "vitest";
import { z } from "zod";

interface Api {
	getUser: {
		request: { method: "GET"; path: "/users/{id}" };
		response: { code: 200; body: { name: string } };
	};
}

interface Chat {
	clientMessages: { ping: { n: number } };
	serverMessages: { pong: { n: number } };
}

const address = { host: "localhost", port: 1 };
const route = { method: "GET", path: "/users/{id}" } as const;
const schema = {
	getUser: {
		request: z.object({ method: z.literal("GET"), path: z.literal("/users/{id}") }),
		response: z.object({ code: z.literal(200) }),
	},
};

const mock = new Server("mock", { protocol: new HttpProtocol<Api>(), listenAddress: address });
const withSchema = new Server("schema", { protocol: new HttpProtocol({ schema }), listenAddress: address });
const loose = new Server("loose", { protocol: new HttpProtocol(), listenAddress: address });
const unary = new Server("unary", {
	protocol: new GrpcUnaryProtocol({ protoPath: "a.proto" }),
	listenAddress: address,
});
const api = new Client("api", { protocol: new HttpProtocol<Api>(), targetAddress: address });
const chat = new AsyncServer("chat", { protocol: new WebSocketProtocol<Chat>(), listenAddress: address });
const tcp = new AsyncServer("tcp", { protocol: new TcpProtocol(), listenAddress: address });
const user = new AsyncClient("user", { protocol: new WebSocketProtocol<Chat>(), targetAddress: address });
const stream = new AsyncClient("stream", {
	protocol: new GrpcStreamProtocol({ protoPath: "a.proto" }),
	targetAddress: address,
});
const queue = new Subscriber<{ orders: { id: string } }>("queue", {
	adapter: new KafkaAdapter({ brokers: ["localhost:9092"] }),
});

/** Never called: the names and the types of the steps are what counts */
type Steps = (test: TestCaseBuilder) => void;

describe("T-FC-06: strictOrder", () => {
	it("every wait step takes it, beside its other options", () => {
		const right: Steps = (test) => {
			test
				.use(mock)
				.waitRequest("getUser", { ...route, strictOrder: true, matcher: ({ params }) => params.id === "7" })
				.mockResponse(() => ({ code: 200, body: { name: "Ada" } }));
			test.use(withSchema).waitRequest("getUser", { strictOrder: true });
			test.use(loose).waitRequest("any", { method: "GET", path: "/any", strictOrder: false });
			test.use(unary).waitRequest("GetUser", { strictOrder: true });

			test.use(api).waitResponse("getUser", { strictOrder: true });
			test.use(api).waitResponse("getUser", "trace");
			const response = test.use(api).waitResponse("getUser", { traceId: "trace", strictOrder: true });
			response.assert(({ body }) => {
				expectTypeOf(body).toEqualTypeOf<{ name: string }>();
				return true;
			});

			test.use(chat).waitMessage("ping", { linkId: "l", matcher: ({ n }) => n > 0, strictOrder: true });
			test.use(chat).waitEvent("pong", { matcher: ({ n }) => n > 0, strictOrder: true });
			test.use(chat).waitConnection("l", { matcher: () => true, strictOrder: true });
			test.use(chat).waitDisconnect("l", { strictOrder: true });
			test.use(tcp).waitMessage("any", { strictOrder: true });

			test.use(user).waitEvent("pong", { matcher: ({ n }) => n > 0, strictOrder: true });
			test.use(stream).waitDisconnect({ strictOrder: true, matcher: ({ code }: DisconnectReason) => code === 14 });

			test.use(queue).waitMessage("orders", { matcher: ({ payload }) => payload.id === "7", strictOrder: true });
			test.use(queue).waitMessageFrom(["orders"], { strictOrder: true });
		};
		expectTypeOf(right).toBeFunction();
	});

	it("the steps without an order refuse it", () => {
		const wrong: Steps = (test) => {
			// @ts-expect-error a hook takes every request at any time
			test.use(mock).onRequest("getUser", { ...route, strictOrder: true });
			// @ts-expect-error the same with a schema
			test.use(withSchema).onRequest("getUser", { strictOrder: true });
			// @ts-expect-error the same for gRPC
			test.use(unary).onRequest("GetUser", { strictOrder: true });
			// @ts-expect-error and for the response of a backend
			test.use(mock).onResponse("getUser", { ...route, strictOrder: true });
			// @ts-expect-error only waitResponse() has options
			test.use(api).onResponse("getUser", { strictOrder: true });
			// @ts-expect-error a request has no order either
			test.use(api).request("getUser", { method: "GET", path: "/users/7", strictOrder: true });
			// @ts-expect-error a hook
			test.use(chat).onMessage("ping", { strictOrder: true });
			// @ts-expect-error a hook
			test.use(chat).onConnection("l", { strictOrder: true });
			// @ts-expect-error a hook
			test.use(user).onEvent("pong", { strictOrder: true });
			// @ts-expect-error a hook
			test.use(queue).onMessage("orders", { strictOrder: true });
		};
		expectTypeOf(wrong).toBeFunction();
	});

	it("it is true or false, and has this name", () => {
		const wrong: Steps = (test) => {
			// @ts-expect-error no text
			test.use(mock).waitRequest("getUser", { ...route, strictOrder: "yes" });
			// @ts-expect-error no text
			test.use(queue).waitMessage("orders", { strictOrder: "yes" });
			// @ts-expect-error another name
			test.use(user).waitEvent("pong", { strict: true });
			// @ts-expect-error another name
			test.use(chat).waitDisconnect("l", { strict: true });
			// @ts-expect-error a trace id is a text
			test.use(api).waitResponse("getUser", { traceId: 7 });
			// @ts-expect-error the client has no matcher for a response
			test.use(api).waitResponse("getUser", { matcher: () => true });
		};
		expectTypeOf(wrong).toBeFunction();
	});
});
