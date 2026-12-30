/**
 * The rebuilt DataSource, Publisher, Subscriber and AsyncClient: adapters in memory, and AsyncClient over TCP.
 */

import { TcpProtocol } from "@testurio/protocol-tcp";
import { type IMQAdapter, Subscriber, type TestCaseBuilder, TestScenario, testCase } from "testurio";
import { describe, expect, it } from "vitest";
import { readable } from "../helpers/readable";
import { kitAsyncServer } from "../kit/async-server";
import { kitAsyncClient, kitDataSource, kitPublisher, kitSubscriber } from "../kit/rest";
import { createFakeAdapter } from "../mocks/fakeDSAdapter";

const textOf = (error: unknown) => readable(error instanceof Error ? error.message : String(error ?? ""));

interface Topics {
	orders: { id: string };
}
interface Own {
	topics: Set<string>;
	handler?: (topic: string, message: { topic: string; payload: unknown }) => unknown;
}

/** A queue in memory that keeps what each handler has returned: false is a message that is not confirmed */
function newBroker() {
	const all = new Set<Own>();
	const confirmed: boolean[] = [];
	const adapter: IMQAdapter<{ topic: string; payload: unknown }> = {
		type: "memory",
		dispose: async () => {},
		createPublisher: async () => ({
			isConnected: true,
			publish: async (topic, payload) => {
				for (const one of all) {
					if (!one.topics.has(topic)) continue;
					confirmed.push((await one.handler?.(topic, { topic, payload })) !== false);
				}
			},
			publishBatch: async () => {},
			close: async () => {},
		}),
		createSubscriber: async () => {
			const own: Own = { topics: new Set() };
			all.add(own);
			return {
				id: "1",
				isConnected: true,
				subscribe: async (topics) => {
					for (const topic of [topics].flat()) own.topics.add(topic);
				},
				unsubscribe: async () => {},
				getSubscribedTopics: () => [...own.topics],
				onMessage: (handler) => {
					own.handler = handler;
				},
				onError: () => {},
				onDisconnect: () => {},
				close: async () => {
					all.delete(own);
				},
			};
		},
	};
	return { adapter, confirmed };
}

describe("T-05: the rebuilt DataSource", () => {
	it("T-05: exec(), retry() and assert()", async () => {
		const db = kitDataSource("db", createFakeAdapter());
		const scenario = new TestScenario({ name: "s", components: [db] });
		let count = 0;

		const { testCases } = await scenario.run(
			testCase("count", (test) => {
				test
					.use(db)
					.exec("count", async () => ++count)
					.retry((n) => n < 3, { interval: 5 })
					.assert("three", (n) => n === 3);
			})
		);

		expect(textOf(testCases[0].error)).toBe("");
		expect(count).toBe(3);
	});
});

describe("T-05: the rebuilt Publisher and Subscriber", () => {
	it("T-05: three test cases at once, each subscribed before its first action", async () => {
		const { adapter } = newBroker();
		const out = kitPublisher<Topics>("out", adapter);
		const into = kitSubscriber<Topics>("in", adapter);
		const scenario = new TestScenario({ name: "s", timeout: 2000, components: [out, into] });

		const { testCases } = await scenario.run(
			...["a", "b", "c"].map((id) =>
				testCase(id, (test) => {
					test.use(out).publish("orders", { id });
					test
						.use(into)
						.waitMessage("orders", (order) => order.id === id)
						.transform((order) => ({ id: order.id.toUpperCase() }))
						.assert("its own", (order) => order.id === id.toUpperCase());
				})
			)
		);

		expect(testCases.map(({ error }) => textOf(error))).toEqual(["", "", ""]);
	});

	type Chain = {
		assert(description: string, check: () => boolean): Chain;
		drop(): void;
	};
	type Hooks = { onMessage(topic: "orders"): Chain };

	const CASES: [string, (into: () => Hooks) => void, boolean][] = [
		[
			"a check that passes",
			(into) =>
				void into()
					.onMessage("orders")
					.assert("good", () => true),
			true,
		],
		[
			"a check that fails",
			(into) =>
				void into()
					.onMessage("orders")
					.assert("bad", () => false),
			false,
		],
		["drop()", (into) => into().onMessage("orders").drop(), true],
		[
			"drop(), and a check of another hook fails",
			(into) => {
				into().onMessage("orders").drop();
				into()
					.onMessage("orders")
					.assert("bad", () => false);
			},
			false,
		],
	];

	it.each(CASES)("T-05: a message with %s is confirmed as by the native Subscriber", async (_, body, expected) => {
		const seen: boolean[][] = [];
		for (const kind of ["native", "rebuilt"] as const) {
			const { adapter, confirmed } = newBroker();
			const out = kitPublisher<Topics>("out", adapter);
			const native = new Subscriber<Topics>("in", { adapter });
			const rebuilt = kitSubscriber<Topics>("in", adapter);
			const into = kind === "native" ? native : rebuilt;
			const scenario = new TestScenario({ name: "s", timeout: 2000, components: [out, into] });
			const hooks = (test: TestCaseBuilder): Hooks => (kind === "native" ? test.use(native) : test.use(rebuilt));
			await scenario.run(
				testCase("one", (test) => {
					body(() => hooks(test));
					test.use(out).publish("orders", { id: "1" });
				})
			);
			seen.push(confirmed);
		}

		expect(seen).toEqual([[expected], [expected]]);
	});
});

describe("T-05: the rebuilt AsyncClient over TCP", () => {
	interface Chat {
		clientMessages: { hello: { n: number } };
		serverMessages: { hi: { n: number } };
	}

	it("T-05: connect, send, an event back, and the end of the connection", async () => {
		const chat = kitAsyncServer("chat", {
			protocol: new TcpProtocol<Chat>(),
			listenAddress: { host: "127.0.0.1", port: 0 },
		});
		const ann = kitAsyncClient("ann", { protocol: new TcpProtocol<Chat>(), targetAddress: () => chat.address });
		const scenario = new TestScenario({ name: "s", timeout: 3000, components: [chat, ann] });

		const { testCases } = await scenario.run(
			testCase("talk", (test) => {
				const [a, server] = [test.use(ann), test.use(chat)];
				a.connect();
				server.waitConnection("a");
				server.onMessage("hello", { linkId: "a" }).mockEvent("hi", ({ n }) => ({ n: n + 1 }));
				a.sendMessage("hello", () => ({ n: 1 }));
				a.waitEvent("hi").assert("two", ({ n }) => n === 2);
				server.disconnect("a");
				a.waitDisconnect();
			})
		);

		expect(textOf(testCases[0].error)).toBe("");
		expect(testCases[0].warnings).toEqual([]);
	});
});
