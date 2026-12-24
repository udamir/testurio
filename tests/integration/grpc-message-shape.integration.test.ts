/**
 * Requests and answers are always `{ payload }`, whatever fields the message has.
 */

import type { GrpcOperationRequest, GrpcOperationResponse } from "@testurio/protocol-grpc";
import { describe, expect, it } from "vitest";
import {
	ANY_PORT,
	shapesOptions,
	startPlainServer,
	streamClient,
	streamServer,
	TEST_PROTO,
	TEST_SERVICE,
	unaryClient,
	unaryServer,
} from "../helpers/grpc-peers";
import { runCase } from "../helpers/run-case";

/** Fields with the names of the parts around a message */
const MESSAGE = { type: "a", payload: { text: "inner" }, metadata: { payload: "b", type: "c" } };

describe("shape of gRPC messages", () => {
	it("T-GRP-13 keeps fields named payload, metadata and type through client, proxy and mock", async () => {
		const server = unaryServer("server", { protocol: shapesOptions });
		const proxy = unaryServer("proxy", { targetAddress: () => server.address, protocol: shapesOptions });
		const client = unaryClient("client", proxy, { protocol: shapesOptions });
		const received: unknown[] = [];
		const keep = ({ payload }: { payload: unknown }) => received.push(payload) > 0;

		const { error } = await runCase([server, proxy, client], (test) => {
			const api = test.use(client);
			api.request("Echo", { payload: MESSAGE });
			const between = test.use(proxy);
			between.onRequest("Echo").assert(keep);
			between.onResponse("Echo").assert(keep);
			test
				.use(server)
				.onRequest("Echo")
				.assert(keep)
				.mockResponse(({ payload }) => ({ payload }));
			api.onResponse("Echo").assert(keep);
		});

		expect(error).toBeUndefined();
		expect(received).toEqual([MESSAGE, MESSAGE, MESSAGE, MESSAGE]);
	});

	it("T-GRP-13 keeps them in the messages of a stream", async () => {
		const options = { protocol: { methodName: "EchoAll" } };
		const server = streamServer("server", options);
		const proxy = streamServer("proxy", { ...options, targetAddress: () => server.address ?? ANY_PORT });
		const client = streamClient("client", proxy, options);
		const received: unknown[] = [];

		const { error } = await runCase([server, proxy, client], (test) => {
			const stream = test.use(client);
			test
				.use(server)
				.onMessage("EchoAll")
				.mockEvent("EchoAll", (message) => {
					received.push(message);
					return message;
				});
			stream.connect();
			stream.sendMessage("EchoAll", MESSAGE);
			stream.waitEvent("EchoAll", { matcher: () => true }).assert((event) => received.push(event) > 0);
		});

		expect(error).toBeUndefined();
		expect(received).toEqual([MESSAGE, MESSAGE]);
	});

	it("T-GRP-14 refuses a request that is not wrapped, or missing", async () => {
		const backend = await startPlainServer(TEST_PROTO, TEST_SERVICE, { GetUser: () => {} });
		const client = unaryClient("client", backend);
		const unwrapped = { user_id: 1 } as unknown as GrpcOperationRequest;
		try {
			const refused = await runCase([client], (test) => test.use(client).request("GetUser", unwrapped));
			expect(refused.failure?.code).toBe("ERR_GRPC_MESSAGE");
			expect(refused.error).toContain(
				'"GetUser" needs { payload, metadata? }, received an object with the keys user_id.\n  Fix: write { payload: { ... } }.'
			);

			const nothing = undefined as unknown as GrpcOperationRequest;
			const missing = await runCase([client], (test) => test.use(client).request("GetUser", nothing));
			expect(missing.failure?.code).toBe("ERR_GRPC_MESSAGE");
			expect(backend.calls()).toBe(0);
		} finally {
			backend.stop();
		}
	});

	it("T-GRP-14 refuses a mock answer that is not wrapped", async () => {
		const server = unaryServer("server");
		const client = unaryClient("client", server);
		const { failure, error } = await runCase([server, client], (test) => {
			const api = test.use(client);
			api.request("GetUser", { payload: {} });
			test
				.use(server)
				.onRequest("GetUser")
				.mockResponse(() => ({ name: "Ann" }) as unknown as GrpcOperationResponse);
			api.onResponse("GetUser").assert(({ code }) => code !== undefined);
		});

		expect(failure?.code).toBe("ERR_GRPC_MESSAGE");
		expect(error).toContain("received an object with the keys name");
	});

	it("T-GRP-14 sends an empty message", async () => {
		const server = unaryServer("server");
		const client = unaryClient("client", server);
		const { error } = await runCase([server, client], (test) => {
			const api = test.use(client);
			api.request("GetUser", { payload: {} });
			test
				.use(server)
				.onRequest("GetUser")
				.mockResponse(() => ({ payload: {} }));
			api.onResponse("GetUser").assert(({ payload }) => Object(payload).user_id === 0);
		});
		expect(error).toBeUndefined();
	});
});
