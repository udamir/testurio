/**
 * Client and Server over HTTP when they are used in the wrong way, or to their limits.
 */

import * as http from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { Client, DataSource, HttpProtocol, Server, TestScenario, testCase } from "testurio";
import { describe, expect, it } from "vitest";
import { getFreePort } from "../helpers/free-port";
import { call, HOST, listen, startBackend } from "../helpers/http-peers";
import { act, runCase } from "../helpers/run-case";
import { createFakeAdapter } from "../mocks/fakeDSAdapter";

const G = { method: "GET", path: "/g" } as const;
const local = (port: number) => ({ host: HOST, port });

function createPair(maxConnections?: number) {
	const server = new Server("srv", { protocol: new HttpProtocol(), listenAddress: local(0) });
	const client = new Client("api", {
		protocol: new HttpProtocol({ maxConnections }),
		targetAddress: () => server.address,
	});
	return { server, client, components: [server, client] };
}

describe("requests that come back", () => {
	it.each(["127.0.0.1", "localhost", "0.0.0.0", "::1"])("T-USE-28: a proxy to itself on %s", async (host) => {
		const port = await getFreePort();
		for (const targetAddress of [{ host, port }, async () => ({ host, port })]) {
			const proxy = new Server("proxy", { protocol: new HttpProtocol(), listenAddress: local(port), targetAddress });
			const result = await new TestScenario({ name: "s", components: [proxy] }).run(
				testCase("t", (test) => act(test, () => call({ port })))
			);
			expect(result.testCases[0].failure?.code).toBe("ERR_PROXY_LOOP");
			expect(result.error).toContain(`proxy (${HOST}:${port}) -> proxy (${HOST}:${port})`);
			// Nothing listens, so there was no request
			await expect(call({ port })).rejects.toMatchObject({ code: "ECONNREFUSED" });
		}
	});

	it("a ring whose addresses are functions is found after the start", async () => {
		const [portA, portB] = [await getFreePort(), await getFreePort()];
		const createProxy = (name: string, port: number, target: number) =>
			new Server(name, {
				protocol: new HttpProtocol(),
				listenAddress: local(port),
				targetAddress: () => local(target),
			});
		const [a, b] = [createProxy("a", portA, portB), createProxy("b", portB, portA)];
		const inScenario = await runCase([a, b], (test) => act(test, () => {}));
		expect(inScenario.failure?.code).toBe("ERR_PROXY_LOOP");
		const inTestCase = await runCase([a], (test) => {
			test.use(b);
			act(test, () => {});
		});
		expect(inTestCase.failure?.code).toBe("ERR_PROXY_LOOP");
	});

	it("T-USE-30: a ring through another program ends with the time of the test", async () => {
		const sockets = new Set<unknown>();
		let open = 0;
		// Sends every request back to the proxy
		const echo = http.createServer((req, res) => {
			const { socket } = req;
			if (!sockets.has(socket)) {
				sockets.add(socket);
				open = Math.max(open, sockets.size);
				socket.on("close", () => sockets.delete(socket));
			}
			http
				.get({ host: HOST, port: proxy.address.port, path: "/g", agent: false }, (answer) => answer.pipe(res))
				.on("error", () => res.destroy());
		});
		const proxy = new Server("proxy", {
			protocol: new HttpProtocol({ maxConnections: 10 }),
			listenAddress: local(0),
			targetAddress: local(await listen(echo)),
		});
		const client = new Client("api", { protocol: new HttpProtocol(), targetAddress: () => proxy.address });
		const result = await runCase(
			[proxy, client],
			(test) => {
				const api = test.use(client);
				api.request("g", G);
				api.onResponse("g").timeout(10_000);
			},
			{ timeout: 400 }
		);
		expect(result.failure?.code).toBe("ERR_TEST_TIMEOUT");
		expect(result.error).toContain('onResponse("g")');
		expect(result.error).toContain('Server "proxy": 11 requests in work');
		expect(open).toBe(10);
	});

	it("T-USE-76: a mock that sends its own request again ends with the time of the test", async () => {
		const { server, client, components } = createPair(10);
		let calls = 0;
		const result = await runCase(
			components,
			(test) => {
				const api = test.use(client);
				test
					.use(server)
					.onRequest("again", G)
					.mockResponse(() => {
						calls++;
						return client.request("again", G);
					});
				api.request("again", G);
				api.onResponse("again").timeout(10_000);
			},
			{ timeout: 300 }
		);
		expect(result.failure?.code).toBe("ERR_TEST_TIMEOUT");
		const named = result.error?.match(/the function given to mockResponse\(\) of step 1/g);
		expect(named).toHaveLength(1);
		expect(calls).toBe(10);
		expect([server.getState(), client.getState()]).toEqual(["stopped", "stopped"]);
	});
});

describe("T-USE-61: waits and requests in the wrong order", () => {
	it("waitRequest() before the request of the same test case", async () => {
		const { server, client, components } = createPair();
		const result = await runCase(components, (test) => {
			test
				.use(server)
				.waitRequest("g", G)
				.timeout(50)
				.mockResponse(() => ({ code: 200 }));
			test.use(client).request("g", G);
		});
		expect(result.failure?.code).toBe("ERR_WAIT_TIMEOUT");
		expect(result.error).toContain('use onRequest(), or move waitRequest("g") behind step 2 request("g")');
	});

	it("waitRequest() with strictOrder after the request has arrived", async () => {
		const { server, client, components } = createPair();
		const result = await runCase(components, (test) => {
			test.use(client).request("g", G).onResponse();
			test
				.use(server)
				.waitRequest("g", { ...G, strictOrder: true })
				.mockResponse(() => ({ code: 200 }));
		});
		expect(result.failure?.code).toBe("ERR_STRICT_ORDER");
		expect(result.error).toMatch(
			/request "g" arrived \d+ ms before waitRequest\(\) of Server "srv"[\s\S]*Fix: remove strictOrder/
		);
	});

	it("waitResponse() with strictOrder, with a slow and with a fast answer", async () => {
		const run = (pause: number) => {
			const { server, client, components } = createPair();
			return runCase(components, (test) => {
				const api = test.use(client);
				test
					.use(server)
					.onRequest("g", G)
					.delay(30)
					.mockResponse(() => ({ code: 200 }));
				api.request("g", G);
				act(test, () => sleep(pause));
				api.waitResponse("g", { strictOrder: true });
			});
		};
		const slow = await run(0);
		expect(slow.passed, slow.error).toBe(true);
		const fast = await run(150);
		expect(fast.failure?.code).toBe("ERR_STRICT_ORDER");
		expect(fast.error).toMatch(
			/response "g" arrived \d+ ms before waitResponse\(\) of Client "api"[\s\S]*Fix: remove strictOrder/
		);
	});
});

describe("T-USE-65: components that do not run", () => {
	it("before the start and after a stop", async () => {
		const { server, client } = createPair();
		await expect(client.request("g", G)).rejects.toMatchObject({
			code: "ERR_NOT_STARTED",
			details: { state: "created" },
		});
		expect(() => client.targetAddress).toThrow(expect.objectContaining({ code: "ERR_NOT_STARTED" }));
		await server.start();
		await client.start();
		expect(client.targetAddress).toEqual(server.address);
		await client.stop();
		await server.stop();
		await expect(client.request("g", G)).rejects.toMatchObject({ details: { state: "stopped" } });
		expect(() => server.address).toThrow(expect.objectContaining({ code: "ERR_NOT_STARTED" }));
	});

	it("a step of stop() on a client that the user has stopped", async () => {
		const { server, client, components } = createPair();
		const scenario = new TestScenario({ name: "s", components });
		scenario.stop((test) => {
			act(test, () => client.stop());
			test.use(client).request("g", G);
		});
		const result = await scenario.run(testCase("t", (test) => act(test, () => server.address)));
		expect(result.passed).toBe(false);
		expect(result.error).toContain('Client "api" is not started (state: stopped)');
	});

	it("a DataSource before its start, and a step after its stop", async () => {
		const db = new DataSource("db", { adapter: createFakeAdapter() });
		expect(() => db.getClient()).toThrow(
			expect.objectContaining({ code: "ERR_NOT_STARTED", details: expect.objectContaining({ state: "created" }) })
		);
		const scenario = new TestScenario({ name: "s", components: [db] });
		scenario.stop((test) => {
			act(test, () => db.stop());
			test.use(db).exec("late", async (client) => client);
		});
		const result = await scenario.run(testCase("t", (test) => act(test, () => db.getClient())));
		expect(result.passed).toBe(false);
		expect(result.error).toContain('DataSource "db" is not started (state: stopped)');
		expect(() => db.getClient()).toThrow(expect.objectContaining({ code: "ERR_NOT_STARTED" }));
	});
});

describe("values that cannot be sent, and large ones", () => {
	it("T-USE-74: in requests and in answers", async () => {
		const circular: Record<string, unknown> = {};
		circular.self = circular;
		const { port, seen } = await startBackend();
		const send = async (data: object) => {
			const client = new Client("api", { protocol: new HttpProtocol(), targetAddress: local(port) });
			const result = await runCase([client], (test) => {
				test
					.use(client)
					.request("g", { method: "POST", path: "/g", ...data })
					.onResponse();
			});
			return result.failure?.code;
		};
		const answer = async (body: unknown) => {
			const { server, components } = createPair();
			let status: number | undefined;
			const result = await runCase(components, (test) => {
				test
					.use(server)
					.onRequest("g", G)
					.mockResponse(() => ({ code: 200, body }));
				act(test, async () => {
					status = (await call({ port: server.address.port, path: "/g" })).status;
				});
			});
			return [status, result.failure?.code];
		};
		for (const body of [circular, { big: 1n }]) {
			expect(await send({ body })).toBe("ERR_ENCODE");
			expect(await answer(body)).toEqual([500, "ERR_INVALID_ANSWER"]);
		}
		expect(await send({ headers: { "x-a": circular } })).toBe("ERR_INVALID_ARGUMENT");
		expect(seen).toEqual([]);
	});

	it("T-USE-78: 50 MB through client, proxy and mock", async () => {
		const { server } = createPair();
		const proxy = new Server("proxy", {
			protocol: new HttpProtocol(),
			listenAddress: local(0),
			targetAddress: () => server.address,
		});
		const client = new Client("api", { protocol: new HttpProtocol(), targetAddress: () => proxy.address });
		const text = "x".repeat(50 * 1024 * 1024);
		const startTime = performance.now();
		const result = await runCase([server, proxy, client], (test) => {
			const api = test.use(client);
			const large = { method: "POST", path: "/large" } as const;
			test
				.use(server)
				.onRequest("large", large)
				.mockResponse((request) => ({ code: 200, body: request.body }));
			api.request("large", { ...large, body: { text } });
			api
				.onResponse("large")
				.assert("has all of it", (res) => (res.body as { text: string }).text.length === text.length)
				.assert("fails", (res) => (res.body as { text: string }).text === "");
		});
		expect(performance.now() - startTime).toBeLessThan(5000);
		expect(result.failure?.code).toBe("ERR_ASSERTION");
		expect(result.error).toContain("fails");
		expect(result.error?.length).toBeLessThan(4096);
	});
});
