/** Start of gRPC servers and clients, and unary calls */

import { GrpcUnaryProtocol } from "@testurio/protocol-grpc";
import { UNARY_OPTIONS } from "./pairs.ts";
import { ANY_PORT, closedLoop, emit, workerArgs } from "./worker.ts";

const { concurrency, total = 0 } = workerArgs<{ concurrency?: number; total?: number }>();

const start = performance.now();
const server = await new GrpcUnaryProtocol(UNARY_OPTIONS).createServer({ listenAddress: ANY_PORT });
const serverStarted = performance.now();
const protocol = new GrpcUnaryProtocol(UNARY_OPTIONS);
const client = await protocol.createClient({ targetAddress: server.address });
const clientStarted = performance.now();
await protocol.createClient({ targetAddress: server.address });
const secondStarted = performance.now();

if (concurrency === undefined) {
	emit({
		serverMs: serverStarted - start,
		clientMs: clientStarted - serverStarted,
		secondClientMs: secondStarted - clientStarted,
	});
} else {
	const response = { payload: { user_id: 1, name: "a", email: "a@b" } };
	server.onRequest(async () => ({ kind: "answer", response }));
	const call = () => client.request("GetUser", { payload: { user_id: 1 } });
	await closedLoop(call, concurrency, 2000);
	emit(await closedLoop(call, concurrency, total));
}
process.exit();
