/** Requests of the HTTP client adapter, one after another on every connection */

import { HttpProtocol, type HttpResponse } from "testurio";
import { bodyOf, startPeer } from "./peer.ts";
import { closedLoop, emit, HOST, workerArgs } from "./worker.ts";

const args = workerArgs<{ method: "GET" | "POST"; size: number; connections: number; total: number }>();
const { method, size, connections, total } = args;

const server = await startPeer({ protocol: "http", size });
const protocol = new HttpProtocol({ maxConnections: connections });
const client = await protocol.createClient({ targetAddress: { host: HOST, port: server.port } });
const request = { method, path: "/users/1", body: method === "POST" ? bodyOf(size) : undefined };

async function call(): Promise<void> {
	const { code, body } = await client.request<typeof request, HttpResponse>("users", request);
	if (code !== 200 || !Object(body).items?.length) throw new Error(`wrong answer, code ${code}`);
}

await closedLoop(call, Math.min(connections, 50), Math.min(total, 3000));
const serverCpu = await server.cpu();
const measured = await closedLoop(call, connections, total);
emit({ ...measured, serverCpuUs: ((await server.cpu()) - serverCpu) / total });
server.stop();
process.exit();
