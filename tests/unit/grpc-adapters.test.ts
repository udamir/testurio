/**
 * Loading of .proto files, and sending on a slow stream.
 */

import { Duplex } from "node:stream";
import { GrpcStreamProtocol, GrpcUnaryProtocol, loadGrpcSchema } from "@testurio/protocol-grpc";
import type { DisconnectReason } from "testurio";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as grpc from "../../packages/protocol-grpc/node_modules/@grpc/grpc-js";
import * as protoLoader from "../../packages/protocol-grpc/node_modules/@grpc/proto-loader";
import { GrpcSchema } from "../../packages/protocol-grpc/src/schema-loader";
import { GrpcStreamServerConnectionAdapter } from "../../packages/protocol-grpc/src/stream.adapters";
import { ANY_PORT, unaryClient, unaryOptions, unaryServer } from "../helpers/grpc-peers";
import { runCase } from "../helpers/run-case";

const GREETERS = ["tests/proto/grpc-greeter-v1.proto", "tests/proto/grpc-greeter-v2.proto"];

describe("names of services", () => {
	it("T-GRP-10 keeps services with the same name in two packages apart", async () => {
		const schema = new GrpcSchema("protocol", await loadGrpcSchema(GREETERS));

		expect(schema.service("greeter.v1.Greeter").Greet.path).toBe("/greeter.v1.Greeter/Greet");
		expect(schema.service("greeter.v2.Greeter").Greet.path).toBe("/greeter.v2.Greeter/Greet");
		expect(() => schema.service("Greeter")).toThrow(
			expect.objectContaining({
				code: "ERR_GRPC_NAME",
				details: expect.objectContaining({ known: ["greeter.v1.Greeter", "greeter.v2.Greeter"] }),
			})
		);
	});

	it("T-GRP-10 calls the service of the package that the options name", async () => {
		const server = unaryServer("server", { protocol: { protoPath: GREETERS, serviceName: "greeter.v2.Greeter" } });
		const client = unaryClient("client", server, {
			protocol: { protoPath: GREETERS, serviceName: "greeter.v2.Greeter" },
		});
		const { error } = await runCase([server, client], (test) => {
			const api = test.use(client);
			api.request("Greet", { payload: { text: "hi" } });
			test
				.use(server)
				.onRequest("Greet")
				.mockResponse(({ payload }) => ({ payload }));
			api.onResponse("Greet").assert(({ payload }) => Object(payload).text === "hi");
		});
		expect(error).toBeUndefined();
	});
});

/** A stream that takes the next write only when it is told to */
class SlowStream extends Duplex {
	readonly metadata = new grpc.Metadata();
	private waiting?: () => void;

	constructor() {
		super({ objectMode: true, highWaterMark: 1 });
	}

	override _read(): void {}

	override _write(_message: unknown, _encoding: string, callback: () => void): void {
		this.waiting = callback;
	}

	next(): void {
		const callback = this.waiting;
		this.waiting = undefined;
		callback?.();
	}
}

describe("sending on a stream", () => {
	const connect = (stream: SlowStream) => {
		const call = stream as unknown as grpc.ServerDuplexStream<unknown, unknown>;
		return new GrpcStreamServerConnectionAdapter({ call, reader: call, writer: call }, { id: "1", methodName: "Echo" });
	};

	it("T-GRP-20 resolves a send when its message is written, without a listener for each", async () => {
		const stream = new SlowStream();
		const connection = connect(stream);
		let sent = 0;
		const sends = Array.from({ length: 1000 }, async (_, index) => {
			await connection.send({ type: "Echo", payload: { index } });
			sent++;
		});

		expect(stream.listenerCount("drain")).toBeLessThanOrEqual(1);
		await new Promise(setImmediate);
		expect(sent).toBe(0);
		stream.next();
		await new Promise(setImmediate);
		expect(sent).toBe(1);
		while (sent < sends.length) {
			stream.next();
			await new Promise(setImmediate);
		}
		await Promise.all(sends);
	});

	it("T-GRP-20 ends the sends that are open when the call ends", async () => {
		const stream = new SlowStream();
		const connection = connect(stream);
		const endings: Array<DisconnectReason | undefined> = [];
		connection.onClose((reason) => endings.push(reason));
		const send = connection.send({ type: "Echo", payload: {} });

		stream.emit("cancelled", "cancelled");

		await expect(send).rejects.toMatchObject({ code: "ERR_NOT_CONNECTED" });
		expect(endings).toHaveLength(1);
		expect(connection.isConnected).toBe(false);
	});
});

describe("loading of .proto files", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("T-GRP-21 happens once for a protocol object, also when components start at the same time", async () => {
		const load = vi.spyOn(protoLoader, "loadSync");
		// The loader also reads its own descriptors, once in a process
		const loads = () => load.mock.calls.filter(([files]) => String(files).endsWith("test-service.proto"));
		const protocols = [
			new GrpcUnaryProtocol(unaryOptions),
			new GrpcStreamProtocol({ ...unaryOptions, methodName: "Stream" }),
		];
		for (const [index, protocol] of protocols.entries()) {
			const servers = await Promise.all([1, 2].map(() => protocol.createServer({ listenAddress: ANY_PORT })));
			const targetAddress = servers[0].address ?? ANY_PORT;
			const clients = await Promise.all([1, 2].map(() => protocol.createClient({ targetAddress })));

			expect(loads()).toHaveLength(index + 1);
			await Promise.all([...clients.map((client) => client.close()), ...servers.map((server) => server.stop())]);
		}
	});

	it("T-GRP-21 is tried again after a failure", async () => {
		const protocol = new GrpcUnaryProtocol({ ...unaryOptions, protoPath: "tests/proto/missing.proto" });
		await expect(protocol.createClient({ targetAddress: ANY_PORT })).rejects.toMatchObject({ code: "ERR_PROTO_LOAD" });
		await protocol.loadSchema(unaryOptions.protoPath);
		const client = await protocol.createClient({ targetAddress: ANY_PORT });
		await client.close();
	});
});
