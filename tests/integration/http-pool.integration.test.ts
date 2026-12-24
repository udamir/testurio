/**
 * Connections of the HTTP client: how many, how long, and what happens when a server closes them.
 */

import type { Socket } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { createClient, failureOf, startBackend, startRawServer, startServer } from "../helpers/http-peers";

const OK = "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n";
const GET = { method: "GET", path: "/" };

describe("connections of the HTTP client", () => {
	it("T-HTC-09: 200 requests at once use 4 connections when that is the limit", async () => {
		const { port, server, seen } = await startBackend(async (_, res) => {
			await sleep(1);
			res.end();
		});
		let connections = 0;
		server.on("connection", () => connections++);
		const client = await createClient({ port }, { maxConnections: 4 });
		const responses = await Promise.all(Array.from({ length: 200 }, () => client.request(GET)));
		expect(responses.every(({ code }) => code === 200)).toBe(true);
		expect(seen).toHaveLength(200);
		expect(connections).toBe(4);
	});

	it("T-HTC-10: close() ends idle connections and requests in flight, also those without a connection", async () => {
		const open = new Set<Socket>();
		const { port, server, seen } = await startBackend((req, res) => {
			if (req.url === "/") res.end();
		});
		const closed: Array<Promise<unknown>> = [];
		server.on("connection", (socket: Socket) => {
			open.add(socket);
			closed.push(new Promise((done) => socket.on("close", () => done(open.delete(socket)))));
		});
		const client = await createClient({ port }, { maxConnections: 2 });
		await Promise.all([client.request(GET), client.request(GET)]);
		const waiting = Array.from({ length: 4 }, () => failureOf(client.request({ method: "GET", path: "/wait" })));
		await expect.poll(() => seen.length).toBe(4);

		await client.close();
		for (const error of await Promise.all(waiting)) {
			expect(error).toMatchObject({ code: "ERR_REQUEST_FAILED", details: { reason: "client stopped" } });
		}
		await Promise.all(closed);
		expect(open.size).toBe(0);
		expect((await failureOf(client.request(GET))).message).toContain("client stopped");
	});

	it("T-HTC-10: nothing stays open after close() and stop()", async () => {
		const connections = () => process.getActiveResourcesInfo().filter((name) => /^(TCP|TLS)/.test(name)).length;
		// Those of the test before this one
		await expect.poll(connections).toBe(0);
		const server = await startServer({ code: 200 });
		const client = await createClient({ port: server.port });
		await Promise.all([client.request(GET), client.request(GET)]);
		expect(connections()).toBeGreaterThan(0);
		await client.close();
		await server.stop();
		await expect.poll(connections).toBe(0);
	});

	it.each(["GET", "PUT", "POST"])("T-HTC-11: %s works after the server has restarted on its port", async (method) => {
		const first = await startBackend();
		const client = await createClient({ port: first.port });
		const request = { method, path: "/", body: method === "GET" ? undefined : { a: 1 } };
		await Promise.all([client.request(request), client.request(request), client.request(request)]);

		await new Promise((done) => {
			first.server.close(done);
			first.server.closeAllConnections();
		});
		const second = await startBackend(undefined, { port: first.port });
		expect(await client.request(request)).toMatchObject({ code: 200, body: { a: 1 } });
		expect(second.seen).toHaveLength(1);
	});

	/** Answers the first request and closes the connection when the second arrives, as if that had crossed the closing */
	const startClosingServer = () => {
		const seen: number[] = [];
		const port = startRawServer((socket, count) => {
			seen.push(count);
			if (count === 2) socket.destroy();
			else socket.write(OK);
		});
		return port.then((port) => ({ port, seen }));
	};
	const IDLE_TIME = 1050;

	it.each([
		["GET", 3],
		["PUT", 3],
		["POST", 2],
	])("T-HTC-11: %s on a connection that the server closes as idle arrives %i times", async (method, count) => {
		const { port, seen } = await startClosingServer();
		const client = await createClient({ port });
		await client.request({ method, path: "/" });
		await sleep(IDLE_TIME);
		const second = client.request({ method, path: "/" });
		if (method === "POST") expect(await failureOf(second)).toMatchObject({ details: { code: "ECONNRESET" } });
		else expect(await second).toMatchObject({ code: 200 });
		expect(seen).toHaveLength(count);
	});

	it("a request that the server refuses by closing the connection is not repeated", async () => {
		const { port, seen } = await startClosingServer();
		const client = await createClient({ port });
		await client.request(GET);
		expect((await failureOf(client.request(GET))).code).toBe("ERR_REQUEST_FAILED");
		expect(seen).toHaveLength(2);
	});

	it("a server that closes a connection right after its answer does no harm", async () => {
		const { port } = await startBackend((req, res) => {
			res.on("finish", () => setImmediate(() => req.socket.destroy()));
			res.end();
		});
		const client = await createClient({ port });
		for (let i = 0; i < 200; i++) {
			await client.request({ method: "POST", path: "/", body: i });
			await sleep(2);
		}
	});
});
