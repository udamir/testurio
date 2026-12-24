/**
 * Handlers that are still running at the end of a test case, and hooks that nothing reached.
 */

import { TcpProtocol } from "@testurio/protocol-tcp";
import { AsyncClient, AsyncServer, scenario, testCase } from "testurio";
import { describe, expect, it } from "vitest";
import { errorOf } from "../helpers/clean-end";
import { getFreePort } from "../helpers/free-port";
import { Probe } from "../helpers/probe-component";

interface Service {
	clientMessages: { ping: { n: number }; bye: { n: number } };
	serverMessages: { pong: { n: number } };
}

async function pair() {
	const address = { host: "127.0.0.1", port: await getFreePort() };
	return {
		server: new AsyncServer("srv", { protocol: new TcpProtocol<Service>(), listenAddress: address }),
		client: new AsyncClient("cli", { protocol: new TcpProtocol<Service>(), targetAddress: address }),
	};
}

describe("the end of a test case", () => {
	it("T-SCN-26: waits for a handler that is still running, and gets its error", async () => {
		const { server, client } = await pair();

		const result = await scenario({ name: "s", components: [server, client] }).run(
			testCase("t", (test) => {
				test
					.use(server)
					.onMessage("bye")
					.delay(100)
					.assert("n is 2", ({ n }) => n === 2);
				test
					.use(server)
					.onMessage("ping")
					.mockEvent("pong", ({ n }) => ({ n }));
				test.use(client).connect();
				test.use(client).sendMessage("bye", { n: 1 });
				test.use(client).sendMessage("ping", { n: 1 });
				test.use(client).waitEvent("pong");
			})
		);

		expect(errorOf(result)).toMatch(/^Assertion failed: n is 2\n/);
		expect(result.testCases[0].failure).toMatchObject({ status: "failed", code: "ERR_ASSERTION" });
	});

	it("T-SCN-26: waits for 1000 ms at most, and not beyond the limit of the test case", async () => {
		const probe = new Probe("p");
		const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
		const run = async (ms: number, timeout?: number) => {
			const { testCases } = await scenario({ name: "s", components: [probe], timeout }).run(
				testCase("t", (test) => {
					test.use(probe).on("event", async () => {
						await wait(ms);
						throw new Error("too late");
					});
					test.use(probe).run("send", () => void probe.receive("event").catch((error) => probe.report(error)));
				})
			);
			return testCases[0];
		};

		expect((await run(100)).error).toMatch(/^too late/);
		const unlimited = await run(1300);
		expect(unlimited.passed).toBe(true);
		expect(unlimited.duration).toBeGreaterThanOrEqual(990);
		expect(unlimited.duration).toBeLessThan(1200);
		expect((await run(1300, 200)).duration).toBeLessThan(400);
	});
});

describe("a hook that was never called", () => {
	const create = async (failOnWarnings?: boolean) => {
		const { server, client } = await pair();
		return scenario({ name: "s", components: [server, client], failOnWarnings }).run(
			testCase("t", (test) => {
				test
					.use(server)
					.onMessage("bye")
					.mockEvent("pong", ({ n }) => ({ n }));
				test
					.use(server)
					.onMessage("ping")
					.mockEvent("pong", ({ n }) => ({ n }));
				test.use(client).connect();
				test.use(client).sendMessage("ping", { n: 1 });
				test.use(client).waitEvent("pong");
			})
		);
	};

	it("T-SCN-27: gives one warning and does not fail the test case", async () => {
		const result = await create();

		expect(result.passed, errorOf(result)).toBe(true);
		expect(result.testCases[0].warnings).toEqual([
			{
				code: "WARN_UNUSED_HOOK",
				message: expect.stringMatching(
					/^AsyncServer "srv": onMessage\("bye"\) was never called\.\n {2}Arrived instead: /
				),
				details: expect.objectContaining({ component: "srv", operation: "bye", hook: "onMessage", step: 1 }),
			},
		]);
	});

	it("T-SCN-28: fails it with failOnWarnings", async () => {
		const result = await create(true);

		expect(result.passed).toBe(false);
		expect(result.testCases[0]).toMatchObject({
			status: "failed",
			error: result.testCases[0].warnings[0].message,
			failure: { status: "failed", code: "WARN_UNUSED_HOOK" },
		});
	});

	it("T-SCN-30: gives no warning after the step that failed", async () => {
		const { server, client } = await pair();

		const result = await scenario({ name: "s", components: [server, client], failOnWarnings: true }).run(
			testCase("t", (test) => {
				test
					.use(server)
					.onMessage("ping")
					.mockEvent("pong", ({ n }) => ({ n }));
				test.use(client).connect();
				test.use(client).waitEvent("pong").timeout(50);
				test
					.use(server)
					.onMessage("bye")
					.mockEvent("pong", ({ n }) => ({ n }));
				test.use(client).sendMessage("bye", { n: 1 });
			})
		);

		expect(errorOf(result)).toMatch(/^Timeout after 50ms: AsyncClient "cli" waited for event "pong"/);
		expect(result.testCases[0].warnings).toMatchObject([{ details: { operation: "ping" } }]);
	});
});
