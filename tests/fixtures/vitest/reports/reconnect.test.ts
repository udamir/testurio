/** A kept connection that ends between two scenarios */

import { once } from "node:events";
import net from "node:net";
import { TcpProtocol } from "@testurio/protocol-tcp";
import { scenarioTest } from "@testurio/vitest";
import { AsyncClient } from "testurio";
import { afterAll, beforeAll, describe } from "vitest";

const connection = Promise.withResolvers<net.Socket>();
const peer = net.createServer((socket) => connection.resolve(socket.on("error", () => {})));
let port = 0;
beforeAll(async () => {
	await once(peer.listen(0, "127.0.0.1"), "listening");
	const address = peer.address();
	if (address && typeof address === "object") port = address.port;
});
afterAll(() => {
	peer.close();
});

const feed = new AsyncClient("feed", {
	protocol: new TcpProtocol(),
	targetAddress: () => ({ host: "127.0.0.1", port }),
	autoConnect: true,
	lifetime: "file",
});

describe("One", () => {
	const test = scenarioTest({ components: [feed] });
	test("First", (t) => t.use(feed).sendMessage("ask", { n: 1 }));
	afterAll(async () => {
		const socket = await connection.promise;
		const ended = once(socket, "close");
		socket.destroy();
		await ended;
		// The client learns it a moment later
		await new Promise((resolve) => setTimeout(resolve, 100));
	});
});
describe("Two", () => {
	const test = scenarioTest({ components: [feed] });
	test("Second", (t) => t.use(feed).sendMessage("ask", { n: 2 }));
	test("Third", (t) => t.use(feed).sendMessage("ask", { n: 3 }));
});
