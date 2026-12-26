/**
 * Runs in a project that has the packed packages installed, once as ES module and once as CommonJS.
 * Prints a SmokeOutput.
 */

import { setTimeout as sleep } from "node:timers/promises";
import { ClickHouseAdapter } from "@testurio/adapter-clickhouse";
import { KafkaAdapter } from "@testurio/adapter-kafka";
import { MongoAdapter } from "@testurio/adapter-mongo";
import { PostgresAdapter } from "@testurio/adapter-pg";
import { RabbitMQAdapter } from "@testurio/adapter-rabbitmq";
import { RedisAdapter } from "@testurio/adapter-redis";
import { defineConfig } from "@testurio/cli";
import { ProtobufCodec } from "@testurio/codec-protobuf";
import { GrpcUnaryProtocol } from "@testurio/protocol-grpc";
import { TcpProtocol } from "@testurio/protocol-tcp";
import { WebSocketProtocol } from "@testurio/protocol-ws";
import { AllureReporter } from "@testurio/reporter-allure";
import {
	type Address,
	AsyncClient,
	AsyncServer,
	Client,
	HttpProtocol,
	Server,
	type StepMetadata,
	type TestFailure,
	TestScenario,
	type TestStepResult,
	testCase,
} from "testurio";
import { createError } from "testurio/internal";

export interface SmokeOutput {
	/** Undefined when the scenario passed */
	http?: string;
	ws?: string;
	/** Exports of the other packages that are no functions */
	missing: string[];
	/** Of the error that an async handler throws */
	stack: string[];
}

/** For a component of the user: the declarations have to reach the installed types, too */
declare module "testurio" {
	interface StepMetadata {
		smokeQuery?: string;
	}
	interface CustomStepTypes {
		smokeStep: true;
	}
}
export const queryOf = ({ smokeQuery }: StepMetadata): number | undefined => smokeQuery?.length;
// @ts-expect-error no such field
export const typo = (metadata: StepMetadata) => metadata.smokeQery;
export const isKnownStep = ({ type }: TestStepResult): boolean => type === "smokeStep" || type === "onResponse";
// @ts-expect-error no such step
export const wrongStep = ({ type }: TestStepResult) => type === "smokeStp";
export const isTimeout = ({ code }: TestFailure): boolean => code === "ERR_WAIT_TIMEOUT";
// @ts-expect-error no such code
export const wrongCode = ({ code }: TestFailure) => code === "ERR_WAIT_TIMEOT";

interface HttpService {
	getUser: {
		request: { method: "GET"; path: "/users/1" };
		response: { code: 200; body: { id: number } };
	};
}

interface WsService {
	clientMessages: { ping: { seq: number } };
	serverMessages: { pong: { seq: number } };
}

const LISTEN = { host: "127.0.0.1", port: 0 };

function addressOf(server: { address?: Address }): Address {
	if (!server.address) throw new Error("The server has not started");
	return server.address;
}

function httpComponents() {
	const server = new Server("server", { protocol: new HttpProtocol<HttpService>(), listenAddress: LISTEN });
	const client = new Client("client", {
		protocol: new HttpProtocol<HttpService>(),
		targetAddress: () => addressOf(server),
	});
	return { server, client };
}

async function runHttp(): Promise<string | undefined> {
	const { server, client } = httpComponents();
	const scenario = new TestScenario({ name: "HTTP", components: [server, client] });
	const { passed, error } = await scenario.run(
		testCase("answers", (test) => {
			test.use(client).request("getUser", { method: "GET", path: "/users/1" });
			test
				.use(server)
				.onRequest("getUser", { method: "GET", path: "/users/1" })
				.mockResponse(() => ({ code: 200, body: { id: 1 } }));
			test
				.use(client)
				.onResponse("getUser")
				.assert(({ code, body }) => code === 200 && body.id === 1);
		})
	);
	return passed ? undefined : (error ?? "failed without an error");
}

async function runWebSocket(): Promise<string | undefined> {
	const server = new AsyncServer("server", { protocol: new WebSocketProtocol<WsService>(), listenAddress: LISTEN });
	const client = new AsyncClient("client", {
		protocol: new WebSocketProtocol<WsService>(),
		targetAddress: () => addressOf(server),
	});
	const scenario = new TestScenario({ name: "WebSocket", components: [server, client] });
	const { passed, error } = await scenario.run(
		testCase("answers", (test) => {
			test
				.use(server)
				.onMessage("ping")
				.mockEvent("pong", ({ seq }) => ({ seq: seq + 1 }));
			test.use(client).connect();
			test.use(client).sendMessage("ping", { seq: 1 });
			test
				.use(client)
				.waitEvent("pong")
				.assert(({ seq }) => seq === 2);
		})
	);
	return passed ? undefined : (error ?? "failed without an error");
}

async function stackOfHandler(): Promise<string[]> {
	const { server, client } = httpComponents();
	const scenario = new TestScenario({ name: "Broken mock", components: [server, client] });
	const { testCases } = await scenario.run(
		testCase("throws", (test) => {
			test.use(client).request("getUser", { method: "GET", path: "/users/1" });
			test
				.use(server)
				.onRequest("getUser", { method: "GET", path: "/users/1" })
				.mockResponse(async () => {
					await sleep(1);
					throw new Error("broken mock");
				});
		})
	);
	return testCases[0].stackTrace?.split("\n") ?? [];
}

const others = {
	AllureReporter,
	ClickHouseAdapter,
	createError,
	defineConfig,
	GrpcUnaryProtocol,
	KafkaAdapter,
	MongoAdapter,
	PostgresAdapter,
	ProtobufCodec,
	RabbitMQAdapter,
	RedisAdapter,
	TcpProtocol,
};

async function main(): Promise<void> {
	const output: SmokeOutput = {
		http: await runHttp(),
		ws: await runWebSocket(),
		missing: Object.entries(others).flatMap(([name, value]) => (typeof value === "function" ? [] : [name])),
		stack: await stackOfHandler(),
	};
	console.log(JSON.stringify(output));
}

void main();
