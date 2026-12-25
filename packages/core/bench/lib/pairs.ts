/**
 * A server and its client for each protocol, with a test case in which both exchange one message.
 */

import { resolve } from "node:path";
import { GrpcStreamProtocol, GrpcUnaryProtocol } from "@testurio/protocol-grpc";
import { TcpProtocol } from "@testurio/protocol-tcp";
import { WebSocketProtocol } from "@testurio/protocol-ws";
import { AsyncClient, AsyncServer, Client, HttpProtocol, Server, type TestCase, testCase } from "testurio";
import { ANY_PORT, addressOf } from "./worker.ts";

export const PROTOCOLS = ["http", "ws", "tcp", "grpc-unary", "grpc-stream"] as const;
export type ProtocolName = (typeof PROTOCOLS)[number];

const protoPath = resolve(import.meta.dirname, "../../../../tests/proto/test-service.proto");
export const UNARY_OPTIONS = { protoPath, serviceName: "test.v1.TestService" };
export const STREAM_OPTIONS = { protoPath, serviceName: "test.v1.StreamTestService", methodName: "DeliveryMessage" };

/** Both components use one protocol object, here and below */
export function httpPair(port = 0) {
	const protocol = new HttpProtocol();
	const server = new Server("server", { protocol, listenAddress: { ...ANY_PORT, port } });
	const client = new Client("client", { protocol, targetAddress: addressOf(server) });
	return { server, client, components: [server, client] };
}

/** Requests with their mocks and responses, each on a path of its own */
export function httpCase({ client, server }: ReturnType<typeof httpPair>, id: number, requests = 1): TestCase {
	return testCase(`case ${id}`, (test) => {
		const [api, mock] = [test.use(client), test.use(server)];
		for (let n = 0; n < requests; n++) {
			const operation = `op${id}-${n}`;
			const route = { method: "GET", path: `/op/${id}/${n}` } as const;
			api.request(operation, route);
			mock.onRequest(operation, route).mockResponse(() => ({ code: 200, body: { id } }));
			api.onResponse(operation).assert(({ body }) => Object(body).id === id);
		}
	});
}

function unaryPair() {
	const protocol = new GrpcUnaryProtocol(UNARY_OPTIONS);
	const server = new Server("server", { protocol, listenAddress: ANY_PORT });
	const client = new Client("client", { protocol, targetAddress: addressOf(server) });
	const exchange = testCase("exchange", (test) => {
		const [api, mock] = [test.use(client), test.use(server)];
		api.request("GetUser", { payload: { user_id: 1 } });
		mock.onRequest("GetUser").mockResponse(() => ({ payload: { user_id: 1, name: "a" } }));
		api.onResponse("GetUser").assert(({ payload }) => Object(payload).user_id === 1);
	});
	return { components: [server, client], exchange };
}

function asyncPair(protocol: WebSocketProtocol | TcpProtocol | GrpcStreamProtocol, ping: object, pong: object) {
	const server = new AsyncServer("server", { protocol, listenAddress: ANY_PORT });
	const client = new AsyncClient("client", { protocol, targetAddress: addressOf(server) });
	const exchange = testCase("exchange", (test) => {
		const [api, mock] = [test.use(client), test.use(server)];
		mock.onMessage("ping").mockEvent("pong", () => pong);
		api.connect();
		api.sendMessage("ping", ping);
		api.waitEvent("pong").assert((event) => event !== undefined);
	});
	return { components: [server, client], exchange };
}

export function createPair(name: ProtocolName) {
	switch (name) {
		case "http": {
			const pair = httpPair();
			return { components: pair.components, exchange: httpCase(pair, 1) };
		}
		case "ws":
			return asyncPair(new WebSocketProtocol(), { n: 1 }, { n: 1 });
		case "tcp":
			return asyncPair(new TcpProtocol(), { n: 1 }, { n: 1 });
		case "grpc-unary":
			return unaryPair();
		case "grpc-stream": {
			const message = { request_id: "1" };
			const protocol = new GrpcStreamProtocol(STREAM_OPTIONS);
			return asyncPair(protocol, { ...message, ping: { timestamp: "1" } }, { ...message, pong: { timestamp: "1" } });
		}
	}
}
