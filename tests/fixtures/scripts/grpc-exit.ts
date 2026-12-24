/**
 * Runs a test case with unary calls and streams, one of them still open, and prints how long the process
 * lives after its end.
 */

import { GrpcStreamProtocol, GrpcUnaryProtocol } from "@testurio/protocol-grpc";
import { AsyncClient, AsyncServer, Client, Server, TestScenario, testCase } from "testurio";

const listenAddress = { host: "127.0.0.1", port: 0 };
const protoPath = "tests/proto/grpc-shapes.proto";
const stream = new GrpcStreamProtocol({ protoPath, methodName: "EchoAll" });
const unary = new GrpcUnaryProtocol({ protoPath });

const server = new Server("server", { protocol: unary, listenAddress });
const client = new Client("client", { protocol: unary, targetAddress: () => server.address });
const streamServer = new AsyncServer("stream server", { protocol: stream, listenAddress });
const streamClient = new AsyncClient("stream client", {
	protocol: stream,
	targetAddress: () => streamServer.address ?? listenAddress,
});

const scenario = new TestScenario({ name: "exit", components: [server, client, streamServer, streamClient] });
const result = await scenario.run(
	testCase("calls", (test) => {
		const api = test.use(client);
		api.request("Echo", { payload: { type: "a" } });
		test
			.use(server)
			.onRequest("Echo")
			.mockResponse(({ payload }) => ({ payload }));
		api.onResponse("Echo");
		const messages = test.use(streamClient);
		messages.connect();
		messages.sendMessage("EchoAll", { type: "a" });
		test.use(streamServer).waitMessage("EchoAll", { matcher: () => true });
	})
);

const endedAt = performance.now();
process.on("exit", () => {
	const { passed, error } = result.testCases[0];
	process.stdout.write(JSON.stringify({ passed, error, lag: performance.now() - endedAt }));
});
