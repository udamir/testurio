/**
 * Prints what the time limits do in this process. A debugger may be attached to it.
 */

import { connect as connectSocket, createServer } from "node:net";
import { GrpcStreamProtocol, GrpcUnaryProtocol } from "@testurio/protocol-grpc";
import { TcpProtocol } from "@testurio/protocol-tcp";
import { WebSocketProtocol } from "@testurio/protocol-ws";
import {
	AsyncClient,
	type AsyncClientOptions,
	AsyncServer,
	Client,
	DataSource,
	HttpProtocol,
	Server,
	scenario,
	type TestCaseBuilder,
	testCase,
} from "testurio";
import { type Component, patience, withLimit } from "testurio/internal";
import { createFakeAdapter } from "../../mocks/fakeDSAdapter";

interface Api {
	get: { request: { method: "GET"; path: "/x" }; response: { code: 200; body: { ok: boolean } } };
}

const GET = { method: "GET", path: "/x" } as const;
const address = { host: "127.0.0.1", port: Number(process.argv[2]) };
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** "passed" or the code of the error */
async function outcome(
	components: Component[],
	build: (test: TestCaseBuilder) => void,
	config: { timeout?: number } = {}
): Promise<string> {
	const { testCases } = await scenario({ name: "limits", components, ...config }).run(testCase("slow", build));
	return testCases[0].failure?.code ?? "passed";
}

function exec(work: () => Promise<unknown>, stepTimeout: number, timeout?: number): Promise<string> {
	const db = new DataSource("db", { adapter: createFakeAdapter() });
	return outcome([db], (test) => test.use(db).exec("waits", work).timeout(stepTimeout), { timeout });
}

function poll(): Promise<string> {
	const db = new DataSource("db", { adapter: createFakeAdapter() });
	let calls = 0;
	return outcome([db], (test) => {
		const step = test.use(db).exec("counts", async () => ++calls);
		step.retry((count) => count < 6, { timeout: 60, interval: 30 });
	});
}

/** An answer after 200 ms */
function request(requestTimeout: number, waitTimeout: number): Promise<string> {
	const server = new Server("srv", { protocol: new HttpProtocol<Api>(), listenAddress: address });
	const protocol = new HttpProtocol<Api>({ timeout: requestTimeout });
	const client = new Client("cli", { protocol, targetAddress: address });
	return outcome([server, client], (test) => {
		test.use(client).request("get", GET);
		test
			.use(server)
			.onRequest("get", GET)
			.delay(200)
			.mockResponse(() => ({ code: 200, body: { ok: true } }));
		test.use(client).onResponse("get").timeout(waitTimeout);
	});
}

/** Accepts connections and never answers. Its port closes with the process. */
async function silentServer(): Promise<{ host: string; port: number }> {
	const { host } = address;
	const server = createServer((socket) => socket.on("error", () => {}));
	await new Promise<void>((resolve) => server.listen(0, host, resolve));
	const bound = server.address();
	if (typeof bound !== "object" || !bound) throw new Error("the server has no address");
	return { host, port: bound.port };
}

/** What comes first: the end of `work`, or 500 ms */
function orNoLimit(work: Promise<string>): Promise<string> {
	return Promise.race([work, wait(500).then(() => "no limit")]);
}

function connect<P extends AsyncClientOptions["protocol"]>(protocol: P, tls?: AsyncClientOptions["tls"]) {
	const client = new AsyncClient("cli", { protocol, targetAddress: silent, autoConnect: true, tls });
	return orNoLimit(
		client.start().then(
			() => "connected",
			(error) => String(error.code)
		)
	);
}

function callGrpc(): Promise<string> {
	const protocol = new GrpcUnaryProtocol({ protoPath, timeout: 50 });
	const client = new Client("cli", { protocol, targetAddress: silent });
	return orNoLimit(outcome([client], (test) => test.use(client).request("Echo", { payload: { type: "a" } })));
}

/** The other side connects 1.3 s late, for example because a breakpoint holds it */
function lateConnection(): Promise<string> {
	const server = new AsyncServer("srv", { protocol: new TcpProtocol(), listenAddress: { ...address, port: 0 } });
	return outcome([server], (test) => {
		const port = server.address?.port ?? 0;
		setTimeout(() => connectSocket(port, address.host).on("error", () => {}), 1300);
		test.use(server).onConnection("peer");
		test.use(server).disconnect("peer");
	});
}

async function endlessStop(): Promise<string | undefined> {
	const adapter = { ...createFakeAdapter(), dispose: () => new Promise<void>(() => {}) };
	const db = new DataSource("db", { adapter });
	const { error } = await scenario({ name: "stop", components: [db], stopTimeout: 50 }).run(
		testCase("empty", () => {})
	);
	return error;
}

const silent = await silentServer();
const protoPath = "tests/proto/grpc-shapes.proto";
const late = withLimit(
	wait(100).then(() => "passed"),
	patience(20),
	() => new Error("late")
);
console.log(
	JSON.stringify({
		patience: patience(1000) ?? "no limit",
		none: patience(0),
		withLimit: await late.catch((error: Error) => error.message),
		scenario: await exec(() => wait(200), 0, 50),
		step: await exec(() => wait(200), 50),
		polling: await poll(),
		request: await request(50, 5000),
		waiting: await request(5000, 50),
		stop: await endlessStop(),
		lateConnection: await lateConnection(),
		webSocket: await connect(new WebSocketProtocol({ timeout: 50 })),
		tcp: await connect(new TcpProtocol({ timeout: 50 }), { insecureSkipVerify: true }),
		grpcStream: await connect(new GrpcStreamProtocol({ protoPath, methodName: "EchoAll", timeout: 50 })),
		grpcUnary: await callGrpc(),
	})
);
// The stop that never ends may hold something
process.exit();
