/** Round trips of WebSocket messages, one at a time on every connection */

import { WebSocketProtocol } from "@testurio/protocol-ws";
import { startPeer } from "./peer.ts";
import { closedLoop, emit, HOST, workerArgs } from "./worker.ts";

const { connections, total } = workerArgs<{ connections: number; total: number }>();
const server = await startPeer({ protocol: "ws" });
const protocol = new WebSocketProtocol();
const message = { type: "m", payload: { data: "x".repeat(100) } };

/** Returns a function that sends a message and waits for the answer */
async function connect(): Promise<() => Promise<void>> {
	const client = await protocol.createClient({ targetAddress: { host: HOST, port: server.port } });
	let onAnswer = () => {};
	client.onMessage(() => onAnswer());
	return () =>
		new Promise((resolve, reject) => {
			onAnswer = resolve;
			client.send(message).catch(reject);
		});
}

const idle = await Promise.all(Array.from({ length: connections }, connect));

/** As many calls run at a time as there are connections, so there is always an idle one */
async function call(): Promise<void> {
	const roundTrip = idle.pop();
	if (!roundTrip) throw new Error("no idle connection");
	await roundTrip();
	idle.push(roundTrip);
}

await closedLoop(call, connections, 5000);
const serverCpu = await server.cpu();
const measured = await closedLoop(call, connections, total);
emit({ ...measured, serverCpuUs: ((await server.cpu()) - serverCpu) / total });
server.stop();
process.exit();
