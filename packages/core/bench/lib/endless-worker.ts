/** Memory of a TCP server whose peer sends data without the delimiter */

import { once } from "node:events";
import { connect } from "node:net";
import { TcpProtocol } from "@testurio/protocol-tcp";
import { ANY_PORT, emit, heapUsed, workerArgs } from "./worker.ts";

const { size, maxLength } = workerArgs<{ size: number; maxLength: number }>();
const CHUNK = Buffer.alloc(2 ** 20, "x");

const server = await new TcpProtocol({ maxLength }).createServer({ listenAddress: ANY_PORT });
let openConnections = 0;
server.onConnection((connection) => {
	openConnections++;
	connection.onMessage(() => {});
	connection.onError(() => {});
	connection.onClose(() => openConnections--);
});

const peer = connect(server.address.port, server.address.host);
// The server ends the connection while the peer still sends
peer.on("error", () => {});
await once(peer, "connect");
await heapUsed();
const before = process.memoryUsage().rss;
let peak = before;
let sent = 0;
while (sent < size && !peer.destroyed) {
	await new Promise((resolve) => peer.write(CHUNK, resolve));
	sent += CHUNK.length;
	peak = Math.max(peak, process.memoryUsage().rss);
}
peer.destroy();
emit({ growthMb: (peak - before) / 2 ** 20, sentMb: sent / 2 ** 20, openConnections });
process.exit();
