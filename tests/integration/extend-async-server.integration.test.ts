/**
 * The rebuilt AsyncServer over real TCP and WebSocket: named connections, events that belong to them, and a proxy.
 */

import { setTimeout as sleep } from "node:timers/promises";
import { TcpProtocol } from "@testurio/protocol-tcp";
import { WebSocketProtocol } from "@testurio/protocol-ws";
import { AsyncClient, AsyncServer, type TestCaseBuilder, TestScenario, testCase } from "testurio";
import { defineComponent, event } from "testurio/extend";
import { describe, expect, it } from "vitest";
import { readable } from "../helpers/readable";
import { act } from "../helpers/run-case";
import { kitAsyncServer } from "../kit/async-server";

interface Chat {
	clientMessages: { hello: { n: number }; bye: { n: number } };
	serverMessages: { news: { text: string }; hi: { n: number } };
}
const listenAddress = { host: "127.0.0.1", port: 0 };
const textOf = (error: unknown) => readable(error instanceof Error ? error.message : String(error ?? ""));
const AT = /tests\/integration\/extend-async-server\.integration\.test\.ts:\d+:\d+/;

describe.each(["TCP", "WebSocket"] as const)("T-02: named connections over %s", (transport) => {
	const protocol = () => (transport === "TCP" ? new TcpProtocol<Chat>() : new WebSocketProtocol<Chat>());
	const newChat = () => kitAsyncServer("chat", { protocol: protocol(), listenAddress });
	const user = (name: string, server: { address: { host: string; port: number } }) =>
		new AsyncClient(name, { protocol: protocol(), targetAddress: () => server.address });

	async function run(
		components: NonNullable<ConstructorParameters<typeof TestScenario>[0]["components"]>,
		cases: Record<string, (test: TestCaseBuilder) => void>
	) {
		const scenario = new TestScenario({ name: "s", timeout: 3000, components });
		const result = await scenario.run(...Object.entries(cases).map(([name, body]) => testCase(name, body)));
		return result.testCases;
	}

	it("T-02: two names, a hook and an event for one, the end of one", async () => {
		const chat = newChat();
		const [ann, bob] = [user("ann", chat), user("bob", chat)];

		const [result] = await run([chat, ann, bob], {
			one: (test) => {
				const [a, b, server] = [test.use(ann), test.use(bob), test.use(chat)];
				a.connect();
				server.waitConnection("ann");
				b.connect();
				server.waitConnection("bob");
				server
					.onMessage("hello", { linkId: "ann" })
					.assert("from ann", ({ n }) => n === 1)
					.mockEvent("hi", ({ n }) => ({ n: n + 10 }));
				server
					.onMessage("hello", { linkId: "bob" })
					.assert("from bob", ({ n }) => n === 2)
					.mockEvent("hi", ({ n }) => ({ n: n + 20 }));
				b.sendMessage("hello", { n: 2 });
				a.sendMessage("hello", { n: 1 });
				a.waitEvent("hi").assert("11", ({ n }) => n === 11);
				b.waitEvent("hi").assert("22", ({ n }) => n === 22);
				server.sendEvent("bob", "news", { text: "only bob" });
				b.waitEvent("news").assert("bob", (news) => news.text === "only bob");
				server.disconnect("bob");
				b.waitDisconnect();
				a.disconnect();
				server.waitDisconnect("ann");
			},
		});

		expect(textOf(result.error)).toBe("");
		expect(result.status).toBe("passed");
		expect(result.warnings).toEqual([]);
	});

	it("T-02: a connection that has ended ends the waits for its messages", async () => {
		const chat = newChat();
		const ann = user("ann", chat);

		const [result] = await run([chat, ann], {
			one: (test) => {
				const [a, server] = [test.use(ann), test.use(chat)];
				a.connect();
				server.waitConnection("ann");
				a.disconnect();
				server.waitMessage("hello", { linkId: "ann" });
			},
		});

		expect(textOf(result.error)).toContain("the connection has ended");
		expect(result.duration).toBeLessThan(1500);
	});

	it("T-02: five test cases at once with the same name, each sees its connection only", async () => {
		const chat = newChat();
		const users = Array.from({ length: 5 }, (_, i) => user(`u${i}`, chat));
		const cases = Object.fromEntries(
			users.map((one, i) => [
				`case ${i}`,
				(test: TestCaseBuilder) => {
					const [u, server] = [test.use(one), test.use(chat)];
					u.connect();
					u.sendMessage("hello", { n: i });
					server.waitMessage("hello", { matcher: ({ n }) => n === i, as: "me" });
					server.sendEvent("me", "news", { text: `for ${i}` });
					u.waitEvent("news").assert("mine", (news) => news.text === `for ${i}`);
					u.sendMessage("bye", { n: i });
					// Without linkId: the events of a named connection are of its test case alone
					server.waitMessage("bye").assert("of my connection", ({ n }) => n === i);
				},
			])
		);

		const results = await run([chat, ...users], cases);

		expect(results.map(({ error }) => textOf(error))).toEqual(["", "", "", "", ""]);
	});

	it("T-02: a connection has one name in a test case", async () => {
		const chat = newChat();
		const ann = user("ann", chat);

		const [result] = await run([chat, ann], {
			one: (test) => {
				const [a, server] = [test.use(ann), test.use(chat)];
				a.connect();
				server.waitConnection("ann");
				server.waitConnection("bob").timeout(200);
			},
		});

		expect(result.status).not.toBe("passed");
		expect(textOf(result.error)).toMatch(/step 3\/3 waitConnection/);
	});

	it("T-02: a hook of another test case that answers all does not get the events of a named connection", async () => {
		const chat = newChat();
		const [ann, bob] = [user("ann", chat), user("bob", chat)];

		const results = await run([chat, ann, bob], {
			named: (test) => {
				const [a, server] = [test.use(ann), test.use(chat)];
				a.connect();
				server.waitConnection("ann");
				server.onMessage("hello", { linkId: "ann" }).mockEvent("hi", () => ({ n: 100 }));
				act(test, () => sleep(150));
				a.sendMessage("hello", { n: 1 });
				a.waitEvent("hi").assert("of its own hook", ({ n }) => n === 100);
			},
			all: (test) => {
				const [b, server] = [test.use(bob), test.use(chat)];
				server.onMessage("hello").mockEvent("hi", () => ({ n: 999 }));
				act(test, () => sleep(60));
				b.connect();
				b.sendMessage("hello", { n: 2 });
				b.waitEvent("hi").assert("of the hook for all", ({ n }) => n === 999);
				act(test, () => sleep(200));
			},
		});

		expect(results.map(({ error }) => textOf(error))).toEqual(["", ""]);
	});

	it("T-02: two test cases that would answer the same message are told", async () => {
		const chat = newChat();
		const ann = user("ann", chat);
		const answers = (test: TestCaseBuilder) => {
			test
				.use(chat)
				.onMessage("hello")
				.mockEvent("hi", ({ n }) => ({ n }));
		};

		const results = await run([chat, ann], {
			first: (test) => {
				answers(test);
				const a = test.use(ann);
				a.connect();
				a.sendMessage("hello", { n: 1 });
				act(test, () => sleep(150));
			},
			second: (test) => {
				answers(test);
				act(test, () => sleep(250));
			},
		});

		expect(results.map(({ failure }) => failure?.code)).toContain("ERR_OVERLAPPING_MOCK");
	});

	it.each([
		["a hook", (server: ReturnType<ReturnType<typeof stepsOf>>) => void server.onMessage("hello", { linkId: "eve" })],
		["a wait", (server: ReturnType<ReturnType<typeof stepsOf>>) => void server.waitMessage("hello", { linkId: "eve" })],
		["an action", (server: ReturnType<ReturnType<typeof stepsOf>>) => server.sendEvent("eve", "news", { text: "" })],
	])("T-02: an unknown name in %s is told with the known names, step and line", async (_, body) => {
		const chat = newChat();
		const ann = user("ann", chat);

		const [result] = await run([chat, ann], {
			one: (test) => {
				const [a, server] = [test.use(ann), test.use(chat)];
				a.connect();
				server.waitConnection("ann");
				body(server);
			},
		});

		expect(result.failure?.code).toBe("ERR_NAME_UNKNOWN");
		expect(textOf(result.error)).toMatch(/AsyncServer "chat".*"eve".*ann/s);
		expect(textOf(result.error)).toMatch(AT);
		expect(textOf(result.error)).toMatch(/step \d+\/\d+/);
	});

	function stepsOf(chat: ReturnType<typeof newChat>) {
		return (test: TestCaseBuilder) => test.use(chat);
	}
});

const said = event<number, string, { id: number }>("said");

/** Emits in start(), with the emit of start(): no test case is meant */
function newFeed(role: "client" | "server") {
	return defineComponent({
		kind: "Feed",
		name: "feed",
		role,
		start: ({ emit, fail }) => {
			const source = { id: 1 };
			return {
				push: (n: number) => {
					emit(said, n, source).catch(fail);
				},
			};
		},
		steps: (make) => ({
			waitSaid: (name?: string) => make.wait(said, { as: name }),
			onSaid: () => make.on(said, { methods: ({ answer }) => ({ reply: answer }) }),
			push: (n: number) => make.action(({ state }) => state.push(n)),
		}),
	});
}

describe("T-02: an event that is emitted in start()", () => {
	const two = async (feed: ReturnType<typeof newFeed>, body: (steps: Steps, seen: number[]) => void) => {
		const seen: number[] = [];
		const scenario = new TestScenario({ name: "s", timeout: 2000, components: [feed] });
		const result = await scenario.run(
			testCase("first", (test) => {
				act(test, () => sleep(50));
				test.use(feed).push(1);
				// A wait blocks its test case, so it comes after the push
				body(test.use(feed), seen);
				act(test, () => sleep(100));
			}),
			testCase("second", (test) => {
				body(test.use(feed), seen);
				act(test, () => sleep(200));
			})
		);
		return { testCases: result.testCases, seen };
	};
	type Steps = ReturnType<typeof stepsOfFeed>;
	const stepsOfFeed = (test: TestCaseBuilder) => test.use(newFeed("client"));

	it("T-02: of a client it reaches each test case that runs", async () => {
		const { testCases, seen } = await two(newFeed("client"), (feed, all) => {
			feed.waitSaid().assert((n) => {
				all.push(n);
				return true;
			});
		});

		expect(testCases.map(({ error }) => textOf(error))).toEqual(["", ""]);
		expect(seen).toEqual([1, 1]);
	});

	it("T-02: of a server two test cases that answer it are told", async () => {
		const { testCases } = await two(newFeed("server"), (feed) => {
			feed.onSaid().reply(() => "yes");
		});

		expect(testCases.map(({ failure }) => failure?.code)).toContain("ERR_OVERLAPPING_MOCK");
	});

	it("T-02: once one test case has a name for its sender, only that one gets it", async () => {
		const feed = newFeed("client");
		const seen: string[] = [];
		const scenario = new TestScenario({ name: "s", timeout: 2000, components: [feed] });

		const { testCases } = await scenario.run(
			testCase("named", (test) => {
				test.use(feed).push(1);
				test.use(feed).waitSaid("source");
				act(test, () => sleep(150));
				test.use(feed).push(2);
				act(test, () => sleep(50));
			}),
			testCase("other", (test) => {
				act(test, () => sleep(60));
				test
					.use(feed)
					.onSaid()
					.assert((n) => {
						seen.push(String(n));
						return true;
					});
				act(test, () => sleep(250));
			})
		);

		expect(testCases.map(({ error }) => textOf(error))).toEqual(["", ""]);
		// The first one has been emitted before anybody had a name for the sender
		expect(seen).toEqual(["1"]);
	});
});

describe("T-03: the rebuilt AsyncServer as a proxy", () => {
	const protocol = () => new TcpProtocol<Chat>();
	const user = (name: string, server: { address: { host: string; port: number } }) =>
		new AsyncClient(name, { protocol: protocol(), targetAddress: () => server.address });

	function chain() {
		const backend = new AsyncServer("backend", { protocol: protocol(), listenAddress });
		const proxy = kitAsyncServer("proxy", {
			protocol: protocol(),
			listenAddress,
			targetAddress: () => backend.address ?? listenAddress,
		});
		return { backend, proxy, ann: user("ann", proxy), bob: user("bob", proxy) };
	}

	it("T-03: one backend connection for each client, transform in both directions", async () => {
		const { backend, proxy, ann, bob } = chain();
		const scenario = new TestScenario({ name: "s", timeout: 3000, components: [backend, proxy, ann, bob] });

		const { testCases } = await scenario.run(
			testCase("proxy", (test) => {
				const [a, b, p, s] = [test.use(ann), test.use(bob), test.use(proxy), test.use(backend)];
				a.connect();
				p.waitConnection("ann");
				s.waitConnection("b-ann");
				b.connect();
				p.waitConnection("bob");
				s.waitConnection("b-bob");
				p.onMessage("hello", { linkId: "ann" }).transform(({ n }) => ({ n: n * 100 }));
				p.onEvent("hi").transform(({ n }) => ({ n: n + 1 }));
				a.sendMessage("hello", { n: 1 });
				s.waitMessage("hello", { linkId: "b-ann" })
					.assert("changed by the proxy", ({ n }) => n === 100)
					.mockEvent("hi", ({ n }) => ({ n }));
				a.waitEvent("hi").assert("changed on the way back", ({ n }) => n === 101);
				b.sendMessage("hello", { n: 2 });
				s.waitMessage("hello", { linkId: "b-bob" })
					.assert("not changed", ({ n }) => n === 2)
					.mockEvent("hi", ({ n }) => ({ n }));
				b.waitEvent("hi").assert("3", ({ n }) => n === 3);
			})
		);

		expect(textOf(testCases[0].error)).toBe("");
		expect(testCases[0].status).toBe("passed");
	});

	it("T-03: a message that the proxy drops does not reach the backend", async () => {
		const { backend, proxy, ann } = chain();
		const scenario = new TestScenario({ name: "s", timeout: 3000, components: [backend, proxy, ann] });
		const arrived: string[] = [];

		const { testCases } = await scenario.run(
			testCase("drop", (test) => {
				const [a, p, s] = [test.use(ann), test.use(proxy), test.use(backend)];
				p.onMessage("bye").drop();
				s.onMessage("bye").assert((payload) => {
					arrived.push(`bye ${payload.n}`);
					return true;
				});
				a.connect();
				a.sendMessage("bye", { n: 1 });
				a.sendMessage("hello", { n: 2 });
				s.waitMessage("hello").assert((payload) => {
					arrived.push(`hello ${payload.n}`);
					return true;
				});
			})
		);

		expect(testCases[0].status).toBe("passed");
		expect(arrived).toEqual(["hello 2"]);
		expect(testCases[0].warnings.map(({ code }) => code)).toEqual(["WARN_UNUSED_HOOK"]);
	});
});
