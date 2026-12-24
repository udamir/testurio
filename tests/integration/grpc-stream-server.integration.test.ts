/**
 * gRPC stream server: connections told apart by metadata, a chosen final status, proxy.
 */

import type { GrpcConnectionContext } from "@testurio/protocol-grpc";
import { GrpcStreamProtocol } from "@testurio/protocol-grpc";
import type { Address, AsyncServerOptions, DisconnectReason } from "testurio";
import { AsyncClient, AsyncServer, TestScenario, testCase } from "testurio";
import { describe, expect, it } from "vitest";
import { status } from "../../packages/protocol-grpc/node_modules/@grpc/grpc-js";
import { getFreePort } from "../helpers/free-port";

interface StreamService {
	clientMessages: {
		ping: { request_id: string; ping: { timestamp: number } };
	};
	serverMessages: {
		pong: { request_id: string; pong: { timestamp: number } };
	};
}

type StreamProtocol = GrpcStreamProtocol<StreamService>;

const newAddress = async (): Promise<Address> => ({ host: "127.0.0.1", port: await getFreePort() });

const createProtocol = (): StreamProtocol =>
	new GrpcStreamProtocol<StreamService>({
		protoPath: "tests/proto/test-service.proto",
		serviceName: "test.v1.StreamTestService",
		methodName: "DeliveryMessage",
	});

const createServer = (
	name: string,
	listenAddress: Address,
	options: Partial<AsyncServerOptions<StreamProtocol>> = {}
): AsyncServer<StreamProtocol> => new AsyncServer(name, { protocol: createProtocol(), listenAddress, ...options });

const createClient = (name: string, targetAddress: Address): AsyncClient<StreamProtocol> =>
	new AsyncClient(name, { protocol: createProtocol(), targetAddress });

const ping = (id: string) => ({ request_id: id, ping: { timestamp: 1 } });
const pong = (id: string) => ({ request_id: id, pong: { timestamp: 1 } });

const hasClientId = (id: string) => ({
	matcher: (context: unknown) => (context as GrpcConnectionContext).metadata["client-id"] === id,
});

describe("gRPC stream server", () => {
	it("links connections by the metadata of the call, not by their order", async () => {
		const address = await newAddress();
		const server = createServer("server", address);
		const [one, two] = [createClient("one", address), createClient("two", address)];
		const scenario = new TestScenario({ name: "Metadata", components: [server, one, two] });

		const result = await scenario.run(
			testCase("each client gets its own event", (test) => {
				const mock = test.use(server);
				const [first, second] = [test.use(one), test.use(two)];

				mock.onConnection("link-1", hasClientId("c-1"));
				mock.onConnection("link-2", hasClientId("c-2"));
				second.connect({ metadata: { "Client-Id": "c-2" } });
				second.sendMessage("ping", ping("2"));
				mock.waitMessage("ping", { matcher: ({ request_id }) => request_id === "2" }).timeout(2000);
				first.connect({ metadata: { "Client-Id": "c-1" } });
				first.sendMessage("ping", ping("1"));
				mock.waitMessage("ping", { matcher: ({ request_id }) => request_id === "1" }).timeout(2000);

				mock.sendEvent("link-1", "pong", pong("1"));
				mock.sendEvent("link-2", "pong", pong("2"));
				first.waitEvent("pong", { matcher: ({ request_id }) => request_id === "1" }).timeout(2000);
				second.waitEvent("pong", { matcher: ({ request_id }) => request_id === "2" }).timeout(2000);
			})
		);

		expect(result.passed, result.testCases[0].error).toBe(true);
	});

	it("ends a stream with a chosen status after the messages sent before", async () => {
		const address = await newAddress();
		const [server, client] = [createServer("server", address), createClient("client", address)];
		const scenario = new TestScenario({ name: "Status", components: [server, client] });

		const result = await scenario.run(
			testCase("the server refuses to go on", (test) => {
				const [mock, stream] = [test.use(server), test.use(client)];
				mock.onConnection("link");
				stream.connect();
				stream.sendMessage("ping", ping("1"));
				mock.waitMessage("ping", { matcher: () => true });
				mock.sendEvent("link", "pong", pong("1"));
				mock.disconnect("link", { code: status.UNAVAILABLE, message: "server stops" });
				stream.waitEvent("pong", { matcher: () => true }).timeout(1000);
				stream
					.waitDisconnect({ matcher: ({ code }) => code === status.UNAVAILABLE })
					.timeout(1000)
					.assert("message", ({ message }) => message === "server stops");
			})
		);

		expect(result.passed, result.testCases[0].error).toBe(true);
	});

	it("waits for events after a reconnect in the same test case", async () => {
		const address = await newAddress();
		const [server, client] = [createServer("server", address), createClient("client", address)];
		const scenario = new TestScenario({ name: "Reconnect", components: [server, client] });

		const result = await scenario.run(
			testCase("the program restarts", (test) => {
				const [mock, stream] = [test.use(server), test.use(client)];
				mock.onMessage("ping").mockEvent("pong", ({ request_id }) => pong(request_id));
				for (const id of ["1", "2"]) {
					mock.onConnection(id);
					stream.connect();
					stream.sendMessage("ping", ping(id));
					stream.waitEvent("pong", { matcher: ({ request_id }) => request_id === id }).timeout(1000);
					mock.disconnect(id, { code: status.UNAVAILABLE, message: `end ${id}` });
					stream.waitDisconnect({ matcher: ({ message }) => message === `end ${id}` }).timeout(1000);
				}
			})
		);

		expect(result.passed, result.testCases[0].error).toBe(true);
	});

	it("does not wait for an event of a connection that has ended", async () => {
		const address = await newAddress();
		const [server, client] = [createServer("server", address), createClient("client", address)];
		const scenario = new TestScenario({ name: "Ended", components: [server, client] });
		const started = Date.now();

		const result = await scenario.run(
			testCase("the server ends the stream", (test) => {
				const [mock, stream] = [test.use(server), test.use(client)];
				mock.onConnection("link");
				stream.connect();
				stream.sendMessage("ping", ping("1"));
				mock.waitMessage("ping", { matcher: () => true });
				mock.disconnect("link", { code: status.ABORTED, message: "second session" });
				stream.waitDisconnect({ matcher: () => true }).timeout(1000);
				stream.waitEvent("pong").timeout(5000);
			})
		);

		expect(result.testCases[0].error).toMatch(/is not connected, waitEvent\("pong"\) .*10 ABORTED: second session/);
		expect(Date.now() - started).toBeLessThan(2000);
	});

	it("as a proxy passes the metadata of the client on", async () => {
		const [backendAddress, proxyAddress] = [await newAddress(), await newAddress()];
		const backend = createServer("backend", backendAddress);
		const proxy = createServer("proxy", proxyAddress, { targetAddress: backendAddress });
		const client = createClient("client", proxyAddress);
		const scenario = new TestScenario({ name: "Proxy", components: [backend, proxy, client] });

		const result = await scenario.run(
			testCase("the backend knows the client", (test) => {
				const [mock, stream] = [test.use(backend), test.use(client)];
				test.use(proxy);
				mock.onConnection("link", hasClientId("c-1"));
				stream.connect({ metadata: { "client-id": "c-1" } });
				stream.sendMessage("ping", ping("1"));
				mock.waitMessage("ping", { matcher: () => true }).timeout(2000);
				mock.sendEvent("link", "pong", pong("1"));
				stream.waitEvent("pong", { matcher: () => true }).timeout(2000);
			})
		);

		expect(result.passed, result.testCases[0].error).toBe(true);
	});

	describe("proxy with a route per connection", () => {
		it("connects each client to its own backend and refuses the others", async () => {
			const [address1, address2, proxyAddress] = [await newAddress(), await newAddress(), await newAddress()];
			const backends = [createServer("backend-1", address1), createServer("backend-2", address2)];
			const routes = new Map([
				["c-1", address1],
				["c-2", address2],
			]);
			const proxy = createServer("proxy", proxyAddress, {
				targetAddress: async (context) => {
					const { metadata } = context as GrpcConnectionContext;
					return routes.get(String(metadata["client-id"])) ?? { code: status.UNAVAILABLE, message: "no route" };
				},
			});
			const clients = ["c-1", "c-2", "c-3"].map((id) => createClient(id, proxyAddress));
			const scenario = new TestScenario({ name: "Routes", components: [...backends, proxy, ...clients] });

			const result = await scenario.run(
				testCase("two routes, one refusal", (test) => {
					test.use(proxy);
					backends.forEach((backend, index) => {
						test
							.use(backend)
							.onMessage("ping")
							.mockEvent("pong", () => pong(`backend-${index + 1}`));
					});
					const streams = clients.map((client) => test.use(client));
					streams.forEach((stream, index) => {
						stream.connect({ metadata: { "client-id": clients[index].name } });
						stream.sendMessage("ping", ping("1"));
					});
					streams[0].waitEvent("pong", { matcher: ({ request_id }) => request_id === "backend-1" });
					streams[1].waitEvent("pong", { matcher: ({ request_id }) => request_id === "backend-2" });
					streams[2].waitDisconnect({
						matcher: ({ code, message }) => code === status.UNAVAILABLE && message === "no route",
					});
				})
			);

			expect(result.passed, result.testCases[0].error).toBe(true);
		});

		it("ends the stream with INTERNAL and fails the test case when the function throws", async () => {
			const address = await newAddress();
			const proxy = createServer("proxy", address, {
				targetAddress: () => {
					throw new Error("route table is empty");
				},
			});
			const client = createClient("client", address);
			const scenario = new TestScenario({ name: "Broken route", components: [proxy, client] });
			let received: DisconnectReason | undefined;

			const result = await scenario.run(
				testCase("no route can be found", (test) => {
					const stream = test.use(client);
					stream.connect();
					stream
						.waitDisconnect({ matcher: () => true })
						.timeout(1000)
						.assert((reason) => {
							received = reason;
							return true;
						});
				})
			);

			expect(received).toMatchObject({ code: status.INTERNAL, message: "route table is empty" });
			expect(result.testCases[0].failure?.code).toBe("ERR_UPSTREAM");
			expect(result.testCases[0].error).toContain("route table is empty");
		});
	});
});
