/**
 * delay() of a mock whose test case is over.
 */

import { setTimeout as pause } from "node:timers/promises";
import { WebSocketProtocol } from "@testurio/protocol-ws";
import { type Address, AsyncClient, AsyncServer, HttpProtocol, Server, scenario, testCase } from "testurio";
import { describe, expect, it } from "vitest";
import { act } from "../helpers/run-case";

const ANY_PORT = { host: "127.0.0.1", port: 0 };

describe("delay() ends with its test case", () => {
	it("in a Server, also when its client still waits", async () => {
		const mock = new Server("mock", { protocol: new HttpProtocol(), listenAddress: ANY_PORT });
		const client = new AbortController();
		let running: Promise<unknown> | undefined;
		const first = testCase("ends before the answer", (test) => {
			test
				.use(mock)
				.onRequest("slow", { method: "GET", path: "/slow" })
				.delay(60_000)
				.mockResponse(() => ({ code: 200 }));
			// A client outside the test does not leave at the end of the test case
			act(test, async () => {
				fetch(`http://127.0.0.1:${mock.address.port}/slow`, { signal: client.signal }).catch(() => {});
				while (!running) {
					await pause(5);
					[running] = mock.runningHandlers(test.testCaseId ?? "");
				}
			});
		});
		let outcome = "";
		const second = testCase("runs while the mock is still started", (test) =>
			act(test, async () => {
				outcome = (await Promise.race([running?.then(() => "ended"), pause(1000, "still waiting")])) as string;
			})
		);
		await scenario({ name: "delays", components: [mock] }).run([first, second]);
		client.abort();
		expect(outcome).toBe("ended");
	});

	it("in an AsyncServer", async () => {
		const mock = new AsyncServer("mock", { protocol: new WebSocketProtocol(), listenAddress: ANY_PORT });
		const client = new AsyncClient("ws", {
			protocol: new WebSocketProtocol(),
			targetAddress: () => mock.address as Address,
		});
		const test = testCase("waits too long", (test) => {
			test
				.use(mock)
				.onMessage("ping")
				.delay(60_000)
				.mockEvent("pong", () => ({}));
			test.use(client).connect();
			test.use(client).sendMessage("ping", {});
			test.use(client).waitEvent("pong").timeout(10_000);
		});
		const { testCases } = await scenario({ name: "delays", components: [mock, client], timeout: 200 }).run(test);
		expect(testCases[0].failure?.code).toBe("ERR_TEST_TIMEOUT");
		const handlers = Promise.all(mock.runningHandlers(testCases[0].testCaseId));
		expect(await Promise.race([handlers.then(() => "ended"), pause(1000, "still waiting")])).toBe("ended");
	});
});
