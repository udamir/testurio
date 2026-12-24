/**
 * An error outside of the steps belongs to the test case that caused it.
 */

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
	AsyncClient,
	AsyncServer,
	Client,
	DataSource,
	HttpProtocol,
	Server,
	type TestCase,
	type TestCaseBuilder,
	TestScenario,
	testCase,
} from "testurio";
import type { Component } from "testurio/internal";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketProtocol } from "../../packages/protocol-ws/src";
import { getFreePort } from "../helpers/free-port";
import { createFakeAdapter } from "../mocks/fakeDSAdapter";

interface HttpService {
	a: { request: { method: "GET"; path: "/a" }; response: { code: 200; body: { ok: boolean } } };
	b: { request: { method: "GET"; path: "/b" }; response: { code: 200; body: { ok: boolean } } };
}

interface WsService {
	clientMessages: { a: { n: number }; b: { n: number } };
	serverMessages: { a: { n: number }; b: { n: number } };
}

type Name = "a" | "b";

const cleanups: Array<() => void> = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
});

/** Both test cases run until the component has reported the error, so that they overlap */
async function runBoth(
	failing: Component,
	components: Component[],
	build: (test: TestCaseBuilder, name: Name) => void
) {
	const store = new DataSource("clock", { adapter: createFakeAdapter() });
	const both = (name: Name): TestCase =>
		testCase(name, (test) => {
			build(test, name);
			test
				.use(store)
				.exec("the error is reported", () =>
					vi.waitFor(() => expect(failing.getUnhandledErrors?.()).not.toEqual([]), { timeout: 2000, interval: 5 })
				);
		});
	const [a, b] = [both("a"), both("b")];
	const scenario = new TestScenario({ name: "Attribution", components: [...components, store] });

	const result = await scenario.run([a, b]);

	return { a, b, results: result.testCases };
}

type Run = Awaited<ReturnType<typeof runBoth>>;

function expectOnlyAFails(component: Component, { a, b, results }: Run, text: string): void {
	const [resultA, resultB] = results;
	expect(resultA.error).toContain(text);
	expect(resultA.passed).toBe(false);
	expect(resultB.passed, resultB.error).toBe(true);
	const owners = () => new Set(component.getUnhandledErrorEntries?.().map((entry) => entry.testCaseId));
	expect(owners()).toEqual(new Set([a.testCaseId]));

	// A test case that starts later
	component.clearUnhandledErrors?.(b.testCaseId);
	expect(owners()).toEqual(new Set([a.testCaseId]));
	component.clearUnhandledErrors?.(a.testCaseId);
	expect(owners()).toEqual(new Set());
}

describe("Errors of parallel test cases", () => {
	it("T-SCN-31: a failed assertion of a Server fails its own test case only", async () => {
		const address = { host: "127.0.0.1", port: await getFreePort() };
		const server = new Server("mock", { protocol: new HttpProtocol<HttpService>(), listenAddress: address });
		const client = new Client("api", { protocol: new HttpProtocol<HttpService>(), targetAddress: address });

		const run = await runBoth(server, [server, client], (test, name) => {
			test
				.use(server)
				.onRequest(name, { method: "GET", path: `/${name}` })
				.assert("is b", () => name === "b")
				.mockResponse(() => ({ code: 200, body: { ok: true } }));
			test.use(client).request(name, { method: "GET", path: `/${name}` });
			test.use(client).onResponse(name).timeout(1000);
		});

		expectOnlyAFails(server, run, "Assertion failed: is b");
	});

	it("T-SCN-31: a failed assertion of an AsyncServer fails its own test case only", async () => {
		const { server, client } = await createWsPair();

		const run = await runBoth(server, [server, client], (test, name) => {
			test
				.use(server)
				.onMessage(name)
				.assert("is b", () => name === "b");
			test.use(client).connect();
			test.use(client).sendMessage(name, { n: 1 });
		});

		expectOnlyAFails(server, run, "Assertion failed: is b");
	});

	it("T-SCN-31: a failed assertion of an AsyncClient fails its own test case only", async () => {
		const { server, client } = await createWsPair();

		const run = await runBoth(client, [server, client], (test, name) => {
			test
				.use(server)
				.onMessage(name)
				.mockEvent(name, ({ n }) => ({ n }));
			test
				.use(client)
				.onEvent(name)
				.assert("is b", () => name === "b");
			test.use(client).connect();
			test.use(client).sendMessage(name, { n: 1 });
		});

		expectOnlyAFails(client, run, "Assertion failed: is b");
	});

	it("T-SCN-31: a request that nobody waits for fails its own test case only", async () => {
		const backend = createServer((request, response) => {
			if (request.url === "/a") request.destroy();
			else response.setHeader("content-type", "application/json").end('{"ok":true}');
		});
		cleanups.push(() => backend.close());
		await new Promise<void>((resolve) => backend.listen(0, "127.0.0.1", resolve));
		const { port } = backend.address() as AddressInfo;
		const client = new Client("api", {
			protocol: new HttpProtocol<HttpService>(),
			targetAddress: { host: "127.0.0.1", port },
		});

		const run = await runBoth(client, [client], (test, name) => {
			test.use(client).request(name, { method: "GET", path: `/${name}` });
			// The end of the scenario aborts requests that are still running
			if (name === "b") test.use(client).onResponse(name).timeout(1000);
		});

		expectOnlyAFails(client, run, "");
	});
});

async function createWsPair() {
	const address = { host: "127.0.0.1", port: await getFreePort() };
	return {
		server: new AsyncServer("mock", { protocol: new WebSocketProtocol<WsService>(), listenAddress: address }),
		client: new AsyncClient("api", { protocol: new WebSocketProtocol<WsService>(), targetAddress: address }),
	};
}
