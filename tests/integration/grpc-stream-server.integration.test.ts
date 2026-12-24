/**
 * gRPC stream server: connections told apart by metadata, a chosen final status, proxy.
 *
 * Port allocation: 28300-28399
 */

import type { GrpcConnectionContext } from "@testurio/protocol-grpc";
import { GrpcStreamProtocol } from "@testurio/protocol-grpc";
import type { Address, AsyncServerOptions } from "testurio";
import { AsyncClient, AsyncServer, TestScenario, testCase } from "testurio";
import { describe, expect, it } from "vitest";

interface StreamService {
	clientMessages: {
		ping: { request_id: string; ping: { timestamp: number } };
	};
	serverMessages: {
		pong: { request_id: string; pong: { timestamp: number } };
	};
}

type StreamProtocol = GrpcStreamProtocol<StreamService>;

let nextPort = 28300;
const newAddress = (): Address => ({ host: "127.0.0.1", port: nextPort++ });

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
		const address = newAddress();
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
});
