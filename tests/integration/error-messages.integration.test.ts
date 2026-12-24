/**
 * What the error of a failed test case tells.
 */

import { TcpProtocol } from "@testurio/protocol-tcp";
import type { TestCaseBuilder } from "testurio";
import { AsyncClient, AsyncServer, Publisher, Subscriber, TestScenario, testCase } from "testurio";
import { describe, expect, it } from "vitest";
import { getFreePort } from "../helpers/free-port";
import { withoutPlace } from "../helpers/without-place";
import { createFakeMQAdapter } from "../mocks/fakeMQAdapter";

interface Service {
	clientMessages: { ping: { n: number } };
	serverMessages: { pong: { n: number }; refused: { n: number } };
}

async function createPair() {
	const address = { host: "127.0.0.1", port: await getFreePort() };
	const server = new AsyncServer("backend", { protocol: new TcpProtocol<Service>(), listenAddress: address });
	const client = new AsyncClient("api", { protocol: new TcpProtocol<Service>(), targetAddress: address });
	const scenario = new TestScenario({ name: "Errors", components: [server, client] });

	return async (
		build: (test: TestCaseBuilder, server: ReturnType<typeof use>[0], client: ReturnType<typeof use>[1]) => void
	) => {
		const result = await scenario.run(testCase("fails", (test) => build(test, ...use(test))));
		return result.testCases[0].error;
	};

	function use(test: TestCaseBuilder) {
		return [test.use(server), test.use(client)] as const;
	}
}

describe("Error of a failed test case", () => {
	it("a timeout names component, step and what arrived instead", async () => {
		const run = await createPair();

		const error = await run((_test, backend, api) => {
			backend.onMessage("ping").mockEvent("refused", ({ n }) => ({ n }));
			api.connect();
			api.sendMessage("ping", { n: 1 });
			api.waitEvent("pong").timeout(200);
		});

		expect(error?.split("\n").slice(0, 2)).toEqual([
			'Timeout after 200ms: AsyncClient "api" waited for event "pong".',
			'  Arrived instead: "refused" (1)',
		]);
	});

	it("contains the failed assertion of the mock that did not answer", async () => {
		const run = await createPair();

		const error = await run((_test, backend, api) => {
			backend
				.onMessage("ping")
				.assert("n is 2", ({ n }) => n === 2)
				.mockEvent("pong", ({ n }) => ({ n }));
			api.connect();
			api.sendMessage("ping", { n: 1 });
			api.waitEvent("pong").timeout(200);
		});

		expect(withoutPlace(error)?.split("\n").slice(0, 4)).toEqual([
			'Timeout after 200ms: AsyncClient "api" waited for event "pong".',
			"  Arrived instead: nothing",
			"Errors outside of the steps:",
			"Assertion failed: n is 2",
		]);
	});

	it("does not name what another test case received at the same time", async () => {
		const adapter = createFakeMQAdapter();
		const publisher = new Publisher("pub", { adapter });
		const subscriber = new Subscriber("sub", { adapter });
		const scenario = new TestScenario({ name: "Parallel", components: [publisher, subscriber] });
		const waitInVain = (topic: string) =>
			testCase(topic, (test) => {
				test.use(publisher).publish(topic, { n: 1 });
				test
					.use(subscriber)
					.waitMessage(topic, { matcher: () => false })
					.timeout(200);
			});

		const { testCases } = await scenario.run(waitInVain("orders"), waitInVain("deals"));

		expect(testCases.map(({ error }) => error?.match(/Arrived instead: .*/)?.[0])).toEqual([
			'Arrived instead: "orders" (1), the first was {',
			'Arrived instead: "deals" (1), the first was {',
		]);
	});
});
