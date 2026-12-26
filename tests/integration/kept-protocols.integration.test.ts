/**
 * Every component and protocol with a lifetime, for two scenarios.
 */

import { Client, DataSource, HttpProtocol, Server, scenario, stopKept, type TestCaseBuilder, testCase } from "testurio";
import type { Component } from "testurio/internal";
import { afterEach, describe, expect, it } from "vitest";
import { newAddress, newClient, newProtocol, newServer, PROTOCOLS } from "../helpers/async-pairs";
import { ANY_PORT, addressOf, streamClient, streamServer, unaryClient, unaryServer } from "../helpers/grpc-peers";
import { watchLife } from "../helpers/outside-client";
import { createFakeAdapter, createInMemoryClient } from "../mocks/fakeDSAdapter";

afterEach(async () => {
	expect(await stopKept()).toEqual([]);
});

/** @param build - Declares the steps of the test case, with the number of the scenario */
async function runTwice(components: Component[], build: (test: TestCaseBuilder, n: number) => void): Promise<void> {
	const lives = components.map(watchLife);
	for (const n of [1, 2]) {
		const result = await scenario({ name: `scenario ${n}`, components, failOnWarnings: true }).run(
			testCase(`scenario ${n}`, (test) => build(test, n))
		);
		expect(result.passed, [result.error, result.testCases[0].error].join("\n")).toBe(true);
	}
	expect(lives).toEqual(lives.map(() => ({ starts: 1, stops: 0 })));
	expect(await stopKept()).toEqual([]);
	expect(lives).toEqual(lives.map(() => ({ starts: 1, stops: 1 })));
}

const GET = { method: "GET", path: "/x" } as const;
const kept = { lifetime: "run" } as const;

describe("kept for two scenarios", () => {
	it("T-92: HTTP Server and Client", async () => {
		const server = new Server("srv", { protocol: new HttpProtocol(), listenAddress: ANY_PORT, ...kept });
		const client = new Client("api", { protocol: new HttpProtocol(), targetAddress: () => server.address, ...kept });
		await runTwice([server, client], (test, n) => {
			test
				.use(server)
				.onRequest("get", GET)
				.mockResponse(() => ({ code: 200, body: { n } }));
			test.use(client).request("get", GET);
			test
				.use(client)
				.onResponse("get")
				.assert(({ body }) => Object(body).n === n);
		});
	});

	it("T-92: gRPC unary, with a proxy", async () => {
		const server = unaryServer("srv", kept);
		const proxy = unaryServer("proxy", { ...kept, targetAddress: addressOf(server) });
		const client = unaryClient("api", proxy, kept);
		await runTwice([server, proxy, client], (test, n) => {
			test
				.use(server)
				.onRequest("GetUser")
				.mockResponse(() => ({ payload: { user_id: n } }));
			test.use(client).request("GetUser", { payload: { user_id: 0 } });
			test
				.use(client)
				.onResponse("GetUser")
				.assert(({ payload }) => Object(payload).user_id === n);
		});
	});

	it("T-92: gRPC stream, with a proxy", async () => {
		const options = { protocol: { methodName: "EchoNested" }, ...kept };
		const server = streamServer("srv", options);
		const proxy = streamServer("proxy", { ...options, targetAddress: () => addressOf(server)() });
		const client = streamClient("feed", proxy, { ...options, autoConnect: true });
		await runTwice([server, proxy, client], (test, n) => {
			test.use(server).onConnection("link");
			test.use(client).sendMessage("EchoNested", { id: "ask" });
			test
				.use(server)
				.onMessage("EchoNested")
				.mockEvent("EchoNested", () => ({ id: `scenario ${n}` }));
			test
				.use(client)
				.waitEvent("EchoNested", { matcher: () => true })
				.assert((event) => Object(event).id === `scenario ${n}`);
			test.use(server).sendEvent("link", "EchoNested", { id: "second" });
			test
				.use(client)
				.waitEvent("EchoNested", { matcher: () => true })
				.assert((event) => Object(event).id === "second");
		});
	});

	it.each(PROTOCOLS)("T-92: %s, with a proxy", async (name) => {
		const [front, back] = [await newAddress(), await newAddress()];
		const server = newServer("srv", back, { protocol: newProtocol(name), ...kept });
		const proxy = newServer("proxy", front, { protocol: newProtocol(name), targetAddress: back, ...kept });
		const client = newClient("feed", front, { protocol: newProtocol(name), autoConnect: true, ...kept });
		await runTwice([server, proxy, client], (test, n) => {
			test.use(server).onConnection("link");
			test.use(client).sendMessage("ping", { n });
			test
				.use(server)
				.onMessage("ping")
				.mockEvent("pong", () => ({ n: n * 10 }));
			test
				.use(client)
				.waitEvent("pong")
				.assert((event) => event.n === n * 10);
			test.use(server).sendEvent("link", "news", { n });
			test
				.use(client)
				.onEvent("news")
				.assert((event) => event.n === n);
			test.use(client).waitEvent("news");
		});
	});

	it("T-92: DataSource", async () => {
		const log: string[] = [];
		const adapter = createFakeAdapter(createInMemoryClient(), {
			onInit: () => log.push("init"),
			onDispose: () => log.push("dispose"),
		});
		const db = new DataSource("db", { adapter, ...kept });
		await runTwice([db], (test, n) => {
			const steps = test.use(db);
			steps
				.exec("reads", async (client) => client.get("n"))
				.assert("the entry of the scenario before", (value) => value === (n === 1 ? null : 1));
			steps.exec("writes", async (client) => client.set("n", n));
		});
		expect(log).toEqual(["init", "dispose"]);
	});
});
