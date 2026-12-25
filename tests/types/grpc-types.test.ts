/**
 * Compile-time checks of the gRPC protocols. `pnpm typecheck` fails when an expected error is missing.
 */

import { GrpcUnaryProtocol } from "@testurio/protocol-grpc";
import { Client, Server, type TestCaseBuilder } from "testurio";
import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";

interface Users {
	GetUser: {
		request: { payload: { id: number } };
		response: { payload: { name: string } };
	};
}

const address = { host: "127.0.0.1", port: 0 };
const client = new Client("client", { protocol: new GrpcUnaryProtocol<Users>(), targetAddress: address });
const server = new Server("server", { protocol: new GrpcUnaryProtocol<Users>(), listenAddress: address });
const request = z.object({ payload: z.object({ id: z.number(), timeout: z.string() }) });
const schemaProtocol = new GrpcUnaryProtocol({ schema: { GetUser: { request } } });
const schemaClient = new Client("schema", { protocol: schemaProtocol, targetAddress: address });
const looseClient = new Client("loose", { protocol: new GrpcUnaryProtocol(), targetAddress: address });
const looseServer = new Server("loose", { protocol: new GrpcUnaryProtocol(), listenAddress: address });

/** Only compiled */
function declare(test: TestCaseBuilder): void {
	const api = test.use(client);
	api.request("GetUser", { payload: { id: 1 } });
	api.request("GetUser", { payload: { id: 1 }, timeout: 100 });
	// @ts-expect-error a limit is a number
	api.request("GetUser", { payload: { id: 1 }, timeout: "100" });
	// @ts-expect-error the message has to be in payload
	api.request("GetUser", { id: 1 });
	// @ts-expect-error a field with the wrong type
	api.request("GetUser", { payload: { id: "1" } });

	const mock = test.use(server);
	mock.onRequest("GetUser", { matcher: ({ payload }) => payload.id === 1 });
	mock.onRequest("GetUser").mockResponse(({ payload }) => ({ payload: { name: String(payload.id) } }));
	mock.onRequest("GetUser").mockResponse(() => ({ payload: { name: "a" }, trailers: { "x-time": "1" } }));
	mock.onRequest("GetUser").mockResponse(() => ({ code: 5, details: "no such user" }));
	// @ts-expect-error the message has to be in payload
	mock.onRequest("GetUser").mockResponse(() => ({ name: "a" }));
	// @ts-expect-error neither a message nor a status
	mock.onRequest("GetUser").mockResponse(() => ({}));

	api.onResponse("GetUser").assert(({ payload, code, trailers }) => {
		expectTypeOf(payload.name).toEqualTypeOf<string>();
		expectTypeOf(code).toEqualTypeOf<number | undefined>();
		return trailers?.["x-time"] === "1";
	});

	test.use(schemaClient).request("GetUser", { payload: { id: 1, timeout: "a field of the service" }, timeout: 100 });

	const loose = test.use(looseClient);
	loose.request("Any", { payload: { id: 1 }, metadata: { "x-id": ["1", "2"], "x-bin": Buffer.from("a") } });
	// @ts-expect-error the message has to be in payload
	loose.request("Any", { id: 1 });
	test
		.use(looseServer)
		.onRequest("Any")
		// @ts-expect-error the message has to be in payload
		.mockResponse(() => ({ name: "a" }));
}

describe("types of the gRPC protocols", () => {
	it("T-GRP-15 accept only wrapped messages", () => {
		expect(declare).toBeTypeOf("function");
	});
});
