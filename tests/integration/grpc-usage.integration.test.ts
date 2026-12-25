/**
 * Wrong options and wrong values of the gRPC protocols, as a user may write them.
 */

import type { GrpcStreamProtocolOptions, GrpcUnaryProtocolOptions } from "@testurio/protocol-grpc";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	type PlainServer,
	SHAPES_PROTO,
	SHAPES_SERVICE,
	shapesOptions,
	startPlainServer,
	streamClient,
	TEST_PROTO,
	unaryClient,
	unaryServer,
} from "../helpers/grpc-peers";
import { runCase } from "../helpers/run-case";

describe("wrong options", () => {
	let backend: PlainServer;
	beforeAll(async () => {
		backend = await startPlainServer(SHAPES_PROTO, SHAPES_SERVICE, {});
	});
	afterAll(() => backend.stop());

	it.each<[string, GrpcUnaryProtocolOptions, string]>([
		["no protoPath", { protoPath: undefined }, "protoPath is missing"],
		["a missing file", { protoPath: "tests/proto/nope.proto" }, "nope.proto"],
		["a broken file", { protoPath: "tests/fixtures/proto/broken.proto" }, "broken.proto"],
		["a missing import", { protoPath: "tests/fixtures/proto/missing-import.proto" }, "not-there.proto"],
	])("T-USE-37 names the file for %s", async (_, protocol, text) => {
		const client = unaryClient("client", backend, { protocol });
		const { failure, error } = await runCase([client], (test) => test.use(client).request("Echo", { payload: {} }));
		expect(failure?.code).toBe("ERR_PROTO_LOAD");
		expect(error).toContain("GrpcUnaryProtocol: cannot load");
		expect(error).toContain(text);
	});

	it("T-USE-37 lists the services for a wrong serviceName", async () => {
		const client = unaryClient("client", backend, { protocol: { serviceName: "test.v1.Nope" } });
		const { failure, error } = await runCase([client], (test) => test.use(client).request("Echo", { payload: {} }));
		expect(failure?.code).toBe("ERR_GRPC_NAME");
		expect(error).toContain('service "test.v1.Nope" is not in the loaded files');
		expect(error).toContain("Available: test.v1.TestService, test.v1.StreamTestService");
	});

	it.each<[string, GrpcStreamProtocolOptions, string]>([
		["a wrong methodName", { methodName: "Nope" }, 'method "Nope" is not in the service'],
		["no methodName", {}, "set the option methodName"],
		["a unary method", { methodName: "Echo" }, 'method "Echo" is no stream, use GrpcUnaryProtocol'],
	])("T-USE-37 lists the streams for %s", async (_, protocol, text) => {
		const client = streamClient("client", backend, { protocol });
		const { failure, error } = await runCase([client], (test) => test.use(client).connect());
		expect(failure?.code).toBe("ERR_GRPC_NAME");
		expect(error).toContain(text);
		expect(error).toContain("Available: EchoAll, Count, Sum");
	});

	it("T-USE-37 refuses options of the wrong type at once", () => {
		const options = { schema: "service.proto" } as unknown as GrpcUnaryProtocolOptions;
		expect(() => unaryClient("client", backend, { protocol: options })).toThrow(
			expect.objectContaining({ code: "ERR_INVALID_SCHEMA" })
		);
		expect(() => unaryClient("client", backend, { protocol: { timeout: -1, protoPath: TEST_PROTO } })).toThrow(
			expect.objectContaining({ code: "ERR_INVALID_OPTION" })
		);
	});
});

describe("values that protobuf cannot hold", () => {
	const circular: { name: string; parent?: unknown } = { name: "root" };
	circular.parent = { name: "child", parent: circular };

	async function grow(payload: unknown) {
		const server = unaryServer("server", { protocol: shapesOptions });
		const client = unaryClient("client", server, { protocol: shapesOptions });
		let received: unknown;
		const { failure, error } = await runCase([server, client], (test) => {
			const api = test.use(client);
			api.request("Grow", { payload });
			test
				.use(server)
				.onRequest("Grow")
				.mockResponse((request) => {
					received = request.payload;
					return { payload: {} };
				});
			api.onResponse("Grow");
		});
		return { failure, error, received };
	}

	it.each([
		["a cycle", circular, "payload.parent.parent"],
		["null in a list", { children: [{ name: "a" }, null] }, "payload.children[1]"],
	])("T-USE-82 names the field with %s", async (_, payload, field) => {
		const { failure, error, received } = await grow(payload);
		expect(failure).toMatchObject({ code: "ERR_GRPC_MESSAGE", error: { details: { field } } });
		expect(error).toContain(field);
		expect(received).toBeUndefined();
	});

	it("T-USE-82 accepts a BigInt, and undefined for a field that is not set", async () => {
		const { error, received } = await grow({ size: 9007199254740993n, name: undefined, parent: undefined });
		expect(error).toBeUndefined();
		expect(received).toMatchObject({ size: "9007199254740993", name: "", parent: null });
	});
});
