/**
 * HTTP servers that stop and start again on the same port.
 */

import { once } from "node:events";
import * as net from "node:net";
import { Client, HttpProtocol, Server, TestScenario, testCase } from "testurio";
import { describe, expect, it } from "vitest";
import { getFreePort } from "../helpers/free-port";
import { CERT, createClient, failureOf, HOST, KEY, startServer } from "../helpers/http-peers";

const GET = { method: "GET", path: "/" };

/** The middle of the measured times: one slow turn of a busy machine says nothing about the code */
function median(times: number[]): number {
	return times.sort((a, b) => a - b)[times.length >> 1];
}

async function stopTime(server: { stop(): Promise<void> }): Promise<number> {
	const start = performance.now();
	await server.stop();
	return performance.now() - start;
}

describe("HTTP server: stop and restart", () => {
	it("T-HTS-01: 100 restarts on one port, each with a connection that is kept open", async () => {
		const listenAddress = { host: HOST, port: await getFreePort() };
		const client = await createClient({ port: listenAddress.port });
		const times: number[] = [];
		for (let run = 0; run < 100; run++) {
			const server = await startServer({ code: 200, body: run }, { listenAddress });
			expect((await client.request(GET)).body).toBe(run);
			times.push(await stopTime(server));
		}
		expect(median(times)).toBeLessThan(20);
	});

	it.each([
		["HTTP", undefined],
		["HTTPS", { cert: CERT, key: KEY }],
	])("T-HTS-02: %s: stops with a request in flight and with foreign connections", async (_, tls) => {
		const listenAddress = { host: HOST, port: await getFreePort() };
		let arrived: () => void = () => {};
		const isInFlight = new Promise<void>((resolve) => {
			arrived = resolve;
		});
		const server = await startServer(
			() => {
				arrived();
				return new Promise(() => {});
			},
			{ listenAddress, tls }
		);
		const client = await createClient({ port: server.port, tls: tls && { insecureSkipVerify: true } });
		const request = failureOf(client.request(GET));
		// It connects and says nothing, not even hello for TLS
		const foreign = net.connect(server.port, HOST);
		foreign.on("error", () => {});
		await Promise.all([isInFlight, once(foreign, "connect")]);

		expect(await stopTime(server)).toBeLessThan(50);
		expect((await request).code).toBe("ERR_REQUEST_FAILED");
		await once(foreign.resume(), "close");
		await startServer({ code: 200 }, { listenAddress });
	});

	it.each([
		["waits until the client has closed an idle connection", 10],
		["does not wait long for a client that keeps an idle connection", undefined],
	])("T-HTS-01: %s", async (_, closeAfter) => {
		const server = await startServer({ code: 200 });
		const idle = net.connect({ port: server.port, host: HOST, allowHalfOpen: true });
		idle.on("error", () => {});
		idle.write("GET / HTTP/1.1\r\nHost: a\r\n\r\n");
		await once(idle, "data");
		let isClosedByClient = false;
		idle.on("end", () => {
			if (closeAfter === undefined) return;
			setTimeout(() => {
				isClosedByClient = true;
				idle.end();
			}, closeAfter);
		});

		expect(await stopTime(server)).toBeLessThan(500);
		expect(isClosedByClient).toBe(closeAfter !== undefined);
		idle.destroy();
	});

	it("T-HTS-01: 600 scenarios one after another with the same components and port", async () => {
		const port = await getFreePort();
		const protocol = new HttpProtocol();
		const server = new Server("mock", { protocol, listenAddress: { host: HOST, port } });
		const client = new Client("api", { protocol, targetAddress: { host: HOST, port } });
		const failures: unknown[] = [];
		for (let run = 0; run < 600; run++) {
			const method = run % 2 ? "POST" : "GET";
			const test = testCase("request", (test) => {
				const api = test.use(client);
				api.request("get", { method, path: `/items/${run}` });
				test
					.use(server)
					.onRequest("get", { method, path: "/items/{id}" })
					.mockResponse(({ params }) => ({ code: 200, body: params }));
				api.onResponse("get").assert(({ body }) => JSON.stringify(body) === `{"id":"${run}"}`);
			});
			const result = await new TestScenario({ name: `run ${run}`, components: [server, client] }).run(test);
			if (!result.passed) failures.push(result.error ?? result.testCases[0].error);
		}
		expect(failures).toEqual([]);
	});
});
