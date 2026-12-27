import assert from "node:assert/strict";
import { GrpcUnaryProtocol } from "@testurio/protocol-grpc";
import { TcpProtocol } from "@testurio/protocol-tcp";
import { WebSocketProtocol } from "@testurio/protocol-ws";
import { scenarioTest } from "@testurio/vitest";
import { type Address, AsyncClient, AsyncServer, Client, expect, Server, type TestCaseBuilder } from "testurio";
import { describe, expect as vitestExpect } from "vitest";
import { service } from "./lib";

const ANY_PORT: Address = { host: "127.0.0.1", port: 0 };
const addressOf = (server: { address: Address | undefined }) => () => server.address ?? ANY_PORT;

interface Feed {
	clientMessages: { ask: { n: number } };
	serverMessages: { answer: { n: number } };
}

/** Far from the check, because Vitest shows the lines around it */
const madeBefore = new Error("made before");
const [given, wanted] = ["s3cret-1", "s3cret-2"];

describe("HTTP", () => {
	const s = service("http");
	const test = scenarioTest({ components: s.components });
	const route = { method: "POST", path: "/work" } as const;

	test("Predicate", (t) => {
		t.use(s.client).request("work", { ...route, body: { label: "one" } });
		t.use(s.server)
			.onRequest("work", route)
			.mockResponse(() => ({ code: 500, body: { label: "one" } }));
		t.use(s.client)
			.onResponse("work")
			.assert("is ok", (response) => response.code === 200); // LINE predicate
	});
	test("Native expect", (t) => {
		t.use(s.client).request("work", { ...route, body: { label: "one" } });
		t.use(s.server)
			.onRequest("work", route)
			.mockResponse(() => ({ code: 200, body: { label: "one" } }));
		t.use(s.client)
			.onResponse("work")
			.assert("has the label", ({ body }) => {
				expect(body).toEqual({ label: "two" }); // LINE expect
			});
	});
	const answers = (t: TestCaseBuilder) => {
		t.use(s.client).request("work", { ...route, body: { label: "one" } });
		t.use(s.server)
			.onRequest("work", route)
			.mockResponse(() => ({ code: 200, body: { label: "one" } }));
		return t.use(s.client).onResponse("work"); // LINE declared
	};
	test("Vitest expect", (t) => {
		answers(t).assert("has the label", ({ body }) => {
			vitestExpect(body).toEqual({ label: "of Vitest" }); // LINE vitest
		});
	});
	test("Node assert", (t) => {
		answers(t).assert("has the label", ({ body }) => {
			assert.equal(body.label, "two"); // LINE node
		});
	});
	test("Throw", (t) => {
		answers(t).assert("has the label", ({ body }) => {
			if (body.label !== "two") throw new Error("not two"); // LINE throw
		});
	});
	test("Async", (t) => {
		answers(t).assert("has the label", async ({ body }) => {
			await Promise.resolve();
			vitestExpect(body.label).toBe("two"); // LINE async
		});
	});
	test("Made before", (t) => {
		answers(t).assert("has the label", () => Promise.reject(madeBefore));
	});
	test("Secret", (t) => {
		t.use(s.client).request("work", { ...route, body: { label: "one" } });
		t.use(s.server)
			.onRequest("work", route)
			.mockResponse(() => ({ code: 200, body: { label: "one" } }));
		t.use(s.client)
			.onResponse("work")
			.assert("has the password", ({ body }) => {
				expect({ ...body, password: given }).toEqual({ label: "one", password: wanted });
			});
	});
	test("Undefined expected", (t) => {
		t.use(s.client).request("work", { ...route, body: { label: "one" } });
		t.use(s.server)
			.onRequest("work", route)
			.mockResponse(() => ({ code: 200, body: { label: "one" } }));
		t.use(s.client)
			.onResponse("work")
			.assert("is empty", ({ body }) => {
				expect<unknown>(body).toEqual(undefined);
			});
	});
	test("Throwing mock", (t) => {
		t.use(s.client).request("work", { ...route, body: { label: "one" } });
		t.use(s.server)
			.onRequest("work", route)
			.mockResponse(() => {
				throw new Error("mock is broken"); // LINE mock
			});
	});
});

describe("gRPC", () => {
	interface Users {
		GetUser: { request: { payload: { user_id: number } }; response: { payload: { user_id: number; name: string } } };
	}
	const proto = `${import.meta.dirname}/../../proto/test-service.proto`;
	const protocol = () => new GrpcUnaryProtocol<Users>({ protoPath: proto, serviceName: "test.v1.TestService" });
	const server = new Server("users", { protocol: protocol(), listenAddress: ANY_PORT });
	const client = new Client("caller", { protocol: protocol(), targetAddress: addressOf(server) });
	const test = scenarioTest({ components: [server, client] });

	test("Unary", (t) => {
		t.use(client).request("GetUser", { payload: { user_id: 1 } });
		t.use(server)
			.onRequest("GetUser")
			.mockResponse(() => ({ payload: { user_id: 1, name: "Alice" } }));
		t.use(client)
			.onResponse("GetUser")
			.assert("is Bob", ({ payload }) => {
				expect(payload.name).toBe("Bob"); // LINE grpc
			});
	});
});

for (const [name, protocol] of [
	["WebSocket", () => new WebSocketProtocol<Feed>()],
	["TCP", () => new TcpProtocol<Feed>()],
] as const) {
	describe(name, () => {
		const server = new AsyncServer("feed", { protocol: protocol(), listenAddress: ANY_PORT });
		const client = new AsyncClient("reader", {
			protocol: protocol(),
			targetAddress: addressOf(server),
			autoConnect: true,
		});
		const test = scenarioTest({ components: [server, client] });

		test("Good", (t) => {
			t.use(client).sendMessage("ask", { n: 1 });
			t.use(server)
				.onMessage("ask")
				.mockEvent("answer", ({ n }) => ({ n: n + 1 }));
			t.use(client)
				.waitEvent("answer")
				.assert((event) => event.n === 2);
		});
		test("Event", (t) => {
			t.use(client).sendMessage("ask", { n: 1 });
			t.use(server)
				.onMessage("ask")
				.mockEvent("answer", ({ n }) => ({ n: n + 1 }));
			t.use(client)
				.waitEvent("answer")
				.assert("is three", ({ n }) => {
					expect(n).toBe(3); // LINE event
				});
		});
	});
}
