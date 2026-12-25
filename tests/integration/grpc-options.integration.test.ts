/**
 * Options of the gRPC protocols: TLS, options of the channel, limits, metadata, and checks of names and fields.
 */

import { readFileSync } from "node:fs";
import { createServer, type Server as NetServer, type Socket } from "node:net";
import type { GrpcConnectionContext } from "@testurio/protocol-grpc";
import { TestScenario, type TlsConfig, testCase } from "testurio";
import { afterEach, describe, expect, it } from "vitest";
import * as grpc from "../../packages/protocol-grpc/node_modules/@grpc/grpc-js";
import {
	ANY_PORT,
	type PlainServer,
	startPlainServer,
	streamClient,
	streamServer,
	TEST_PROTO,
	TEST_SERVICE,
	unaryClient,
	unaryServer,
} from "../helpers/grpc-peers";
import { runCase, warningsOf } from "../helpers/run-case";

const cert = readFileSync("tests/fixtures/tls/cert.pem", "utf8");
const key = readFileSync("tests/fixtures/tls/key.pem", "utf8");
const REQUEST = { payload: { user_id: 1 } };
const USER = { payload: { user_id: 1, name: "Ann" } };

const servers: PlainServer[] = [];
afterEach(() => {
	for (const server of servers.splice(0)) server.stop();
});

async function startBackend(getUser: grpc.handleUnaryCall<unknown, unknown>): Promise<PlainServer> {
	const server = await startPlainServer(TEST_PROTO, TEST_SERVICE, { GetUser: getUser });
	servers.push(server);
	return server;
}

describe("TLS of gRPC", () => {
	async function run(serverTls: TlsConfig | undefined, clientTls: TlsConfig | undefined, host = "localhost") {
		const server = unaryServer("server", { tls: serverTls });
		const client = unaryClient("client", server, {
			tls: clientTls,
			targetAddress: () => ({ host, port: server.address.port }),
		});
		return runCase([server, client], (test) => {
			const api = test.use(client);
			api.request("GetUser", REQUEST);
			test
				.use(server)
				.onRequest("GetUser")
				.mockResponse(() => USER);
			api.onResponse("GetUser");
		});
	}

	it("T-GRP-07 uses no TLS with enabled: false", async () => {
		const off = { enabled: false, cert, key };
		expect((await run(off, undefined)).error).toBeUndefined();
		expect((await run(undefined, off)).error).toBeUndefined();
	});

	it("T-GRP-07 trusts the authorities of ca only", async () => {
		expect((await run({ cert, key }, { ca: cert })).error).toBeUndefined();
		const untrusted = await run({ cert, key }, {});
		expect(untrusted.failure?.code).toBe("ERR_REQUEST_FAILED");
		expect(untrusted.error).toContain("14 UNAVAILABLE");
	});

	it("T-GRP-07 accepts every certificate with insecureSkipVerify", async () => {
		expect((await run({ cert, key }, { insecureSkipVerify: true })).error).toBeUndefined();
	});

	it("T-GRP-07 expects the certificate of serverName", async () => {
		expect((await run({ cert, key }, { ca: cert, serverName: "localhost" }, "127.0.0.1")).error).toBeUndefined();
		const other = await run({ cert, key }, { ca: cert, serverName: "other.example" });
		expect(other.failure?.code).toBe("ERR_REQUEST_FAILED");
	});

	it("T-GRP-07 refuses a certificate without its key", () => {
		expect(() => unaryServer("server", { tls: { cert } })).toThrow(
			expect.objectContaining({ code: "ERR_INVALID_TLS", details: expect.objectContaining({ field: "key" }) })
		);
	});
});

describe("options of the channel", () => {
	/** An answer of 5 MB; grpc-js accepts 4 MB */
	async function runLarge(channelOptions?: grpc.ChannelOptions) {
		const backend = await startBackend((_, answer) => answer(null, { name: "x".repeat(5 * 1024 * 1024) }));
		const client = unaryClient("client", backend, { protocol: { channelOptions } });
		return runCase([client], (test) => {
			const api = test.use(client);
			api.request("GetUser", REQUEST);
			api.onResponse("GetUser");
		});
	}

	it("T-GRP-08 reports an answer that is too large", async () => {
		const { failure, error } = await runLarge();
		expect(failure?.code).toBe("ERR_REQUEST_FAILED");
		expect(error).toContain("8 RESOURCE_EXHAUSTED");
	});

	it("T-GRP-08 passes channelOptions on to the client", async () => {
		const { error } = await runLarge({ "grpc.max_receive_message_length": 10 * 1024 * 1024 });
		expect(error).toBeUndefined();
	});

	it("T-GRP-08 passes channelOptions on to the server", async () => {
		const server = unaryServer("server", { protocol: { channelOptions: { "grpc.max_receive_message_length": 100 } } });
		const client = unaryClient("client", server);
		const { error } = await runCase([server, client], (test) => {
			const api = test.use(client);
			api.request("UpdateUser", { payload: { name: "x".repeat(200) } });
			api.onResponse("UpdateUser");
		});
		expect(error).toContain("8 RESOURCE_EXHAUSTED");
	});
});

describe("metadata", () => {
	const BYTES = Buffer.from([0, 200, 255]);
	/** HTTP/2 joins repeated texts, and grpc-js does not tell the single ones */
	const RECEIVED = { "x-one": "1", "x-many": "1, 2", "key-bin": BYTES, "keys-bin": [BYTES, Buffer.from("b")] };
	const SENT = { ...RECEIVED, "x-many": ["1", "2"] };

	it.each([false, true])("T-GRP-09 passes lists and Buffers in both directions (proxy: %s)", async (isProxied) => {
		const server = unaryServer("server");
		const proxy = unaryServer("proxy", { targetAddress: () => server.address });
		const client = unaryClient("client", isProxied ? proxy : server);
		const received: unknown[] = [];

		const result = await runCase(isProxied ? [server, proxy, client] : [server, client], (test) => {
			const api = test.use(client);
			api.request("GetUser", { ...REQUEST, metadata: SENT });
			if (isProxied) test.use(proxy).onRequest("GetUser");
			test
				.use(server)
				.onRequest("GetUser")
				.mockResponse(({ metadata }) => {
					received.push(metadata);
					return { ...USER, metadata: SENT, trailers: SENT };
				});
			api.onResponse("GetUser").assert(({ metadata, trailers }) => received.push(metadata, trailers) === 3);
		});

		expect(result.error).toBeUndefined();
		const [request, ...answers] = received;
		expect(request).toMatchObject(RECEIVED);
		expect(answers).toEqual([RECEIVED, RECEIVED]);
	});

	it.each([false, true])("T-GRP-09 gives them to the context of a stream (proxy: %s)", async (isProxied) => {
		const server = streamServer("server");
		const proxy = streamServer("proxy", {
			targetAddress: () => server.address ?? ANY_PORT,
			protocol: { methodName: "EchoAll" },
		});
		const client = streamClient("client", isProxied ? proxy : server, { protocol: { methodName: "EchoAll" } });
		const between = isProxied ? [proxy] : [];
		let received: unknown;

		const result = await runCase([server, ...between, client], (test) => {
			const stream = test.use(client);
			test.use(server).onConnection("link", {
				matcher: (context) => {
					received = (context as GrpcConnectionContext).metadata;
					return true;
				},
			});
			stream.connect({ metadata: SENT });
			stream.sendMessage("EchoAll", { type: "a" });
			test.use(server).waitMessage("EchoAll", { matcher: () => true });
		});

		expect(result.error).toBeUndefined();
		expect(received).toMatchObject(RECEIVED);
	});

	it("T-GRP-09 refuses values that cannot be sent", async () => {
		const server = unaryServer("server");
		const client = unaryClient("client", server);
		const request = { ...REQUEST, metadata: { "x-id": "ok\n" } };
		const { failure } = await runCase([server, client], (test) => test.use(client).request("GetUser", request));
		expect(failure).toMatchObject({ code: "ERR_INVALID_ARGUMENT" });
	});
});

describe("names and fields", () => {
	it("T-GRP-11 answers UNIMPLEMENTED for a method without a mock", async () => {
		const server = unaryServer("server");
		const client = unaryClient("client", server);
		const result = await runCase([server, client], (test) => {
			const api = test.use(client);
			test.use(server);
			api.request("GetUser", REQUEST);
			api.onResponse("GetUser").assert(({ code }) => code === grpc.status.UNIMPLEMENTED);
		});

		expect(result.error).toBeUndefined();
		expect(warningsOf(result)).toEqual(["WARN_UNEXPECTED_MESSAGE"]);
	});

	it("T-GRP-11 refuses a method that the service does not have", async () => {
		const backend = await startBackend((_, answer) => answer(null, {}));
		const client = unaryClient("client", backend);
		const { failure, error } = await runCase([client], (test) => test.use(client).request("Nope", REQUEST));

		expect(failure?.code).toBe("ERR_GRPC_NAME");
		expect(error).toContain('"Nope"');
		expect(error).toContain("GetUser");
		expect(backend.calls()).toBe(0);
	});

	const wrong = { payload: { user_id: { x: 1 } } };

	it("T-GRP-12 warns about unknown fields of a request, and refuses wrong types", async () => {
		const backend = await startBackend((_, answer) => answer(null, {}));
		const client = unaryClient("client", backend);
		const unknown = await runCase([client], (test) => {
			test.use(client).request("GetUser", { payload: { usr_id: 1 } });
		});
		expect(unknown.error).toBeUndefined();
		expect(warningsOf(unknown)).toEqual(["WARN_UNKNOWN_FIELD"]);
		expect(unknown.warnings[0].message).toContain("test.v1.GetUserRequest");
		expect(unknown.warnings[0].message).toContain("usr_id");

		const { failure, error } = await runCase([client], (test) => test.use(client).request("GetUser", wrong));
		expect(failure?.code).toBe("ERR_GRPC_MESSAGE");
		expect(error).toContain("payload.user_id");
		expect(backend.calls()).toBe(1);
	});

	it("T-GRP-12 does the same for the answer of a mock", async () => {
		const server = unaryServer("server");
		const client = unaryClient("client", server);
		const answerWith = (payload: object) =>
			runCase([server, client], (test) => {
				const api = test.use(client);
				api.request("GetUser", REQUEST);
				test
					.use(server)
					.onRequest("GetUser")
					.mockResponse(() => ({ payload }));
				api.onResponse("GetUser").assert(({ code }) => code !== undefined);
			});

		const unknown = await answerWith({ usr_id: 1 });
		expect(unknown.error).toBeUndefined();
		expect(warningsOf(unknown)).toEqual(["WARN_UNKNOWN_FIELD"]);
		expect(unknown.warnings[0].message).toContain("test.v1.GetUserResponse");

		const refused = await answerWith(wrong.payload);
		expect(refused.failure).toMatchObject({
			code: "ERR_GRPC_MESSAGE",
			error: { details: { component: "server", field: "payload.user_id" } },
		});
	});

	it("T-GRP-12 checks the messages of a stream as well", async () => {
		const server = streamServer("server");
		const client = streamClient("client", server, { protocol: { methodName: "EchoAll" } });
		const send = (message: object) =>
			runCase([server, client], (test) => {
				const stream = test.use(client);
				test.use(server).onMessage("EchoAll");
				stream.connect();
				stream.sendMessage("EchoAll", message);
			});

		const unknown = await send({ typ: "a" });
		expect(unknown.warnings[0]).toMatchObject({ code: "WARN_UNKNOWN_FIELD", details: { fields: ["typ"] } });
		expect((await send({ type: 5 })).failure?.code).toBe("ERR_GRPC_MESSAGE");
	});
});

describe("limits", () => {
	const silent: Array<{ server: NetServer; sockets: Set<Socket> }> = [];
	afterEach(() => {
		for (const { server, sockets } of silent.splice(0)) {
			server.close();
			for (const socket of sockets) socket.destroy();
		}
	});

	it("T-GRP-22 ends a call without an answer after the timeout", async () => {
		const backend = await startBackend(() => {});
		const client = unaryClient("client", backend, { protocol: { timeout: 100 } });
		const { failure, error } = await runCase([client], (test) => {
			const api = test.use(client);
			api.request("GetUser", REQUEST);
			api.onResponse("GetUser");
		});
		expect(failure?.code).toBe("ERR_REQUEST_TIMEOUT");
		expect(error).toContain("100 ms");
	});

	// The clocks of Node and of grpc-js differ by up to a millisecond
	it("T-GRP-22 names the timeout for every call without an answer", async () => {
		const backend = await startBackend(() => {});
		const client = unaryClient("client", backend, { protocol: { timeout: 10 } });
		const { testCases } = await new TestScenario({ name: "late", components: [client] }).run(
			Array.from({ length: 100 }, (_, i) =>
				testCase(`call ${i}`, (test) => {
					const api = test.use(client);
					api.request("GetUser", REQUEST);
					api.onResponse("GetUser");
				})
			)
		);
		expect(new Set(testCases.map(({ failure }) => failure?.code))).toEqual(new Set(["ERR_REQUEST_TIMEOUT"]));
	});

	it("T-GRP-22 ends the opening of a stream after the timeout", async () => {
		const sockets = new Set<Socket>();
		const server = createServer((socket) => sockets.add(socket));
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		silent.push({ server, sockets });
		const bound = server.address();
		const address = { host: "127.0.0.1", port: typeof bound === "object" && bound ? bound.port : 0 };
		const client = streamClient("client", { address }, { protocol: { methodName: "EchoAll", timeout: 100 } });

		const { failure } = await runCase([client], (test) => test.use(client).connect());
		expect(failure).toMatchObject({ code: "ERR_CONNECT_TIMEOUT", error: { details: { timeout: 100 } } });
	});
});
