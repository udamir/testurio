/** Messages in one direction through the adapters of a protocol, client and server in one process */

import { GrpcStreamProtocol } from "@testurio/protocol-grpc";
import { TcpProtocol } from "@testurio/protocol-tcp";
import { WebSocketProtocol } from "@testurio/protocol-ws";
import { STREAM_OPTIONS } from "./pairs.ts";
import { ANY_PORT, cpuSince, emit, workerArgs } from "./worker.ts";

const PROTOCOLS = {
	"tcp delimiter": () => new TcpProtocol(),
	"tcp length": () => new TcpProtocol({ lengthFieldLength: 4 }),
	ws: () => new WebSocketProtocol(),
	grpc: () => new GrpcStreamProtocol(STREAM_OPTIONS),
};
const { name, size, total } = workerArgs<{ name: keyof typeof PROTOCOLS; size: number; total: number }>();

const protocol = PROTOCOLS[name]();
const server = await protocol.createServer({ listenAddress: ANY_PORT });
let received = 0;
let expected = 0;
let onAll = () => {};
server.onConnection((connection) => {
	connection.onMessage(() => {
		if (++received === expected) onAll();
	});
	connection.onClose(() => {});
	connection.onError(console.error);
});
const client = await protocol.createClient({ targetAddress: server.address });
const text = "x".repeat(size);
const message =
	name === "grpc"
		? { type: "data", payload: { request_id: "1", data: { key: text } } }
		: { type: "m", payload: { data: text } };

async function send(count: number): Promise<void> {
	received = 0;
	expected = count;
	const all = new Promise<void>((resolve) => {
		onAll = resolve;
	});
	await Promise.all([all, ...Array.from({ length: count }, () => client.send(message))]);
}

if (total > 100) await send(Math.min(1000, total));
const [start, cpu] = [performance.now(), process.cpuUsage()];
await send(total);
const ms = performance.now() - start;
const memoryMb = process.memoryUsage().rss / 2 ** 20;
emit({ ms, perSecond: total / (ms / 1000), cpuUs: cpuSince(cpu) / total, memoryMb });
process.exit();
