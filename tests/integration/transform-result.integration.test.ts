/**
 * What a transform() of AsyncServer returns goes on. The types refuse one without a result; JavaScript does not.
 */

import { TcpProtocol } from "@testurio/protocol-tcp";
import { WebSocketProtocol } from "@testurio/protocol-ws";
import { AsyncClient, AsyncServer, Client, HttpProtocol, Server, type TestCaseBuilder, testCase } from "testurio";
import { describe, expect, it } from "vitest";
import { newAddress, PROTOCOLS, type ProtocolName, runAll } from "../helpers/async-pairs";
import { pause } from "../helpers/pause";

// Without a service, so that the types let everything pass, as JavaScript does
const newLoose = (name: ProtocolName) => (name === "TCP" ? new TcpProtocol() : new WebSocketProtocol());

type LooseServer = AsyncServer<ReturnType<typeof newLoose>>;

/** "ping" to the backend and "pong" back, through a proxy with these hooks */
async function sendThrough(
	name: ProtocolName,
	payload: unknown,
	hooks: (test: TestCaseBuilder, proxy: LooseServer) => void
) {
	const [backendAddress, address] = [await newAddress(), await newAddress()];
	const backend = new AsyncServer("backend", { protocol: newLoose(name), listenAddress: backendAddress });
	const proxy = new AsyncServer("proxy", {
		protocol: newLoose(name),
		listenAddress: address,
		targetAddress: backendAddress,
	});
	const client = new AsyncClient("client", { protocol: newLoose(name), targetAddress: address });
	const [atBackend, atClient]: [unknown[], unknown[]] = [[], []];
	const result = await runAll(
		[backend, proxy, client],
		testCase("one message", (test) => {
			hooks(test, proxy);
			test
				.use(backend)
				.onMessage("ping")
				.assert((message) => {
					atBackend.push(message);
				})
				.mockEvent("pong", () => payload);
			test
				.use(client)
				.onEvent("pong")
				.assert((message) => {
					atClient.push(message);
				});
			test.use(client).connect();
			test.use(client).sendMessage("ping", payload);
			pause(test, 60);
		})
	);
	return { result: result.testCases[0], atBackend, atClient };
}

const nothing = () => {};

describe.each(PROTOCOLS)("transform() of AsyncServer, %s", (name) => {
	const data = { seq: 1 };

	it.each([
		["to the backend", "ping", "onMessage"],
		["back to the client", "pong", "onEvent"],
	] as const)("T-03: without a result fails the test case, %s, and the message goes on as it came", async (_, type, step) => {
		const { result, atBackend, atClient } = await sendThrough(name, data, (test, proxy) => {
			test.use(proxy)[step](type).transform(nothing);
		});

		expect(result?.failure).toMatchObject({ status: "broken", code: "ERR_INVALID_ANSWER" });
		expect(result?.error).toContain(
			`AsyncServer "proxy": transform() of "${type}" returned undefined, expected the message, or drop() to stop it.`
		);
		expect(result?.error).toContain('At: test case "one message"');
		expect({ atBackend, atClient }).toEqual({ atBackend: [data], atClient: [data] });
	});

	it("T-03: an async one, and one behind another transform()", async () => {
		const { result, atBackend } = await sendThrough(name, data, (test, proxy) => {
			test
				.use(proxy)
				.onMessage("ping")
				.transform(() => ({ seq: 2 }))
				.transform(async () => {});
		});

		expect(result?.failure?.code).toBe("ERR_INVALID_ANSWER");
		expect(atBackend).toEqual([data]);
	});

	it("T-03: in a mock before mockEvent(), and in a wait", async () => {
		const address = await newAddress();
		const server = new AsyncServer("mock", { protocol: newLoose(name), listenAddress: address });
		const client = new AsyncClient("client", { protocol: newLoose(name), targetAddress: address });
		const answered: unknown[] = [];
		const run = (step: "onMessage" | "waitMessage") =>
			runAll(
				[server, client],
				testCase(step, (test) => {
					test.use(client).connect();
					test.use(client).sendMessage("ping", data);
					test
						.use(server)
						[step]("ping")
						.transform(nothing)
						.mockEvent("pong", (message) => {
							answered.push(message);
							return data;
						});
					pause(test, 60);
				})
			);

		const [hook, wait] = [await run("onMessage"), await run("waitMessage")];

		for (const { testCases } of [hook, wait]) {
			expect(testCases[0]?.failure).toMatchObject({ status: "broken", code: "ERR_INVALID_ANSWER" });
			expect(testCases[0]?.error).toContain('AsyncServer "mock": transform() of "ping" returned undefined');
		}
		expect(wait.testCases[0]?.error).toContain('step 3/4 waitMessage("ping")');
		expect(answered).toEqual([]);
	});

	it("T-04: null is a result", async () => {
		const { result, atBackend, atClient } = await sendThrough(name, data, (test, proxy) => {
			test
				.use(proxy)
				.onMessage("ping")
				.transform(() => null);
		});

		expect(result?.error).toBeUndefined();
		expect({ atBackend, atClient }).toEqual({ atBackend: [null], atClient: [data] });
	});

	it("T-04: a message without data needs no result", async () => {
		const { result, atBackend } = await sendThrough(name, undefined, (test, proxy) => {
			test.use(proxy).onMessage("ping").transform(nothing);
			test.use(proxy).onEvent("pong").transform(nothing);
		});

		expect(result?.error).toBeUndefined();
		expect(atBackend).toEqual([undefined]);
	});
});

describe("transform() of what is no message", () => {
	it("T-04: the end of a connection has no data", async () => {
		const address = await newAddress();
		const server = new AsyncServer("mock", { protocol: newLoose("TCP"), listenAddress: address });
		const client = new AsyncClient("client", { protocol: newLoose("TCP"), targetAddress: address });
		const result = await runAll(
			[server, client],
			testCase("connection", (test) => {
				test.use(client).connect();
				test.use(server).waitConnection("a").transform(nothing);
				test.use(client).disconnect();
				test.use(server).waitDisconnect("a").transform(nothing);
			})
		);

		expect(result.testCases[0]?.error).toBeUndefined();
	});
});

interface Backend {
	getUser: { request: { method: "GET"; path: "/v2/users/{id}" }; response: { code: 200; body: { id: number } } };
}
interface Front {
	getUser: {
		request: { method: "GET"; path: "/users/{id}" };
		response: { code: 200; body: { id: number } } | { code: 503; body: { error: string } };
	};
}
/** What passes through the proxy: also the path that only the backend knows */
interface Both {
	getUser: {
		request: { method: "GET"; path: "/users/{id}" | "/v2/users/{id}" };
		response: Front["getUser"]["response"];
	};
}

describe("transform() of an HTTP proxy with a service", () => {
	it("T-17: sends a request on to another path and an answer with another status, both in its service", async () => {
		const address = { host: "localhost", port: 0 };
		const backend = new Server("backend", { protocol: new HttpProtocol<Backend>(), listenAddress: address });
		const proxy = new Server("proxy", {
			protocol: new HttpProtocol<Both>(),
			listenAddress: address,
			targetAddress: () => backend.address,
		});
		const client = new Client("client", { protocol: new HttpProtocol<Front>(), targetAddress: () => proxy.address });
		const result = await runAll(
			[backend, proxy, client],
			testCase("one request", (test) => {
				test.use(client).request("getUser", { method: "GET", path: "/users/7" });
				const hooks = test.use(proxy);
				hooks
					.onRequest("getUser", { method: "GET", path: "/users/{id}" })
					.transform((request) => ({ ...request, path: `/v2/users/${request.params.id}` }));
				test
					.use(backend)
					.onRequest("getUser", { method: "GET", path: "/v2/users/{id}" })
					.mockResponse(({ params }) => ({ code: 200, body: { id: Number(params.id) } }));
				hooks
					.onResponse("getUser", { method: "GET", path: "/users/{id}" })
					.assert("user 7", (response) => response.code === 200 && response.body.id === 7)
					.transform(() => ({ code: 503, body: { error: "down" } }));
				test
					.use(client)
					.onResponse("getUser")
					.assert((response) => response.code === 503 && response.body.error === "down");
			})
		);

		expect(result.testCases[0]?.error).toBeUndefined();
		expect(result.passed).toBe(true);
	});
});
