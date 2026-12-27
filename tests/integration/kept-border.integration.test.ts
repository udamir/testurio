/**
 * What is under way when one scenario ends and the next one begins: messages and requests of other systems
 * through a kept component, and a kept component that starts or stops at that moment.
 */

import { setImmediate as nextTurn } from "node:timers/promises";
import { GrpcStreamProtocol } from "@testurio/protocol-grpc";
import { TcpProtocol } from "@testurio/protocol-tcp";
import { WebSocketProtocol } from "@testurio/protocol-ws";
import {
	type Address,
	AsyncServer,
	type AsyncServerStepBuilder,
	type ClientProtocolConfig,
	HttpProtocol,
	type IAsyncProtocol,
	Server,
	scenario,
	stopKept,
	type TestCaseBuilder,
	type TestResult,
	testCase,
} from "testurio";
import type { Component } from "testurio/internal";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { newAddress, newClient, newServer, type ProtocolName } from "../helpers/async-pairs";
import {
	ANY_PORT,
	addressOf,
	callPlain,
	shapesOptions,
	startPlainServer,
	TEST_PROTO,
	TEST_SERVICE,
	unaryServer,
} from "../helpers/grpc-peers";
import { call, startBackend } from "../helpers/http-peers";
import { Probe } from "../helpers/probe-component";
import { act, warningsOf } from "../helpers/run-case";
import { openSocket, startWsServer } from "../helpers/ws-peers";

const HOST = "127.0.0.1";
const LONG = 60_000;
const kept = { lifetime: "run" } as const;
const empty = testCase("empty", (test) => act(test, () => {}));
const never = () => new Promise<never>(() => {});

afterEach(async () => {
	expect(await stopKept()).toEqual([]);
});

async function until(isTrue: () => boolean): Promise<void> {
	while (!isTrue()) await new Promise((done) => setTimeout(done, 1));
}

/** Lets what is ready run. A test that needs more of them finds less, but never fails for it. */
async function turns(): Promise<void> {
	for (let n = 0; n < 20; n++) await nextTurn();
}

function expectPassed({ passed, testCases, error }: TestResult): void {
	expect(passed, [error, ...testCases.map((testCase) => testCase.error)].join("\n")).toBe(true);
}

const run = (components: Component[], ...testCases: ReturnType<typeof testCase>[]): Promise<TestResult> =>
	scenario({ name: "next", components, failOnWarnings: true }).run(testCases);

type StreamName = ProtocolName | "gRPC stream";
const STREAMS: StreamName[] = ["WebSocket", "TCP", "gRPC stream"];
/** A message that all three can send in both directions */
const TYPE = "EchoNested";

interface Echo {
	clientMessages: { EchoNested: { id: string } };
	serverMessages: { EchoNested: { id: string } };
}

function streamProtocol(name: StreamName): IAsyncProtocol<Echo> {
	if (name === "TCP") return new TcpProtocol<Echo>();
	if (name === "WebSocket") return new WebSocketProtocol<Echo>();
	return new GrpcStreamProtocol<Echo>({ ...shapesOptions, methodName: TYPE });
}

const idOf = (payload: unknown): string => Object(payload).id;

/** A proxy between two systems that are no components */
async function newLine(name: StreamName, options: { lifetime?: "run" } = kept) {
	const [front, back] = [await newAddress(), await newAddress()];
	const [arrived, returned]: [string[], string[]] = [[], []];
	const backend = await streamProtocol(name).createServer({ listenAddress: back });
	onTestFinished(() => backend.stop());
	const connected = Promise.withResolvers<(id: string) => Promise<void>>();
	backend.onConnection((connection) => {
		connection.onMessage(({ payload }) => arrived.push(idOf(payload)));
		connected.resolve((id) => connection.send({ type: TYPE, payload: { id } }));
	});
	const proxy = new AsyncServer("proxy", {
		protocol: streamProtocol(name),
		listenAddress: front,
		targetAddress: back,
		...options,
	});
	/** Connects the client in front of the running proxy */
	const connect = async () => {
		const client = await streamProtocol(name).createClient({ targetAddress: front, connectionId: "outside" });
		onTestFinished(() => client.close());
		client.onMessage(({ payload }) => returned.push(idOf(payload)));
		return (id: string) => client.send({ type: TYPE, payload: { id } });
	};
	return { proxy, connect, arrived, returned, sendBack: async (id: string) => (await connected.promise)(id) };
}

/** A kept proxy whose backend takes no message, and says so when `go` was called */
async function newSlowBackend() {
	const [listenAddress, targetAddress] = [await newAddress(), await newAddress()];
	const [asked, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
	class SlowProtocol extends WebSocketProtocol<Echo> {
		override async createClient(config: ClientProtocolConfig) {
			const client = await super.createClient(config);
			client.send = async () => {
				asked.resolve();
				await go.promise;
				throw new Error("not taken");
			};
			return client;
		}
	}
	const backend = await streamProtocol("WebSocket").createServer({ listenAddress: targetAddress });
	onTestFinished(() => backend.stop());
	const front = new AsyncServer("proxy", { protocol: new SlowProtocol(), listenAddress, targetAddress, ...kept });
	return { front, asked: asked.promise, go: go.resolve, socket: () => openSocket(listenAddress.port) };
}

type Hook = ReturnType<AsyncServerStepBuilder<IAsyncProtocol<Echo>>["onMessage"]>;

describe("a message inside of a hook when its scenario ends", () => {
	/** @param begin - Called when the part of the hook runs that is cut off */
	type AddTo = (hook: Hook, begin: () => void) => unknown;
	const long = (begin: () => void) => () => {
		begin();
		return LONG;
	};
	const hangs = (begin: () => void) => () => {
		begin();
		return never();
	};
	const changed = () => ({ id: "x" });
	const cases: Array<[string, AddTo, string[]]> = [
		["in a delay()", (hook, begin) => hook.delay(long(begin)), ["1", "2", "3"]],
		["in a handler that never ends", (hook, begin) => hook.transform(hangs(begin)), ["1", "2", "3"]],
		["before a transform()", (hook, begin) => hook.delay(long(begin)).transform(changed), ["1", "2", "3"]],
		["after a transform()", (hook, begin) => hook.transform(changed).delay(long(begin)), ["x", "2", "3"]],
		["before a drop()", (hook, begin) => hook.delay(long(begin)).drop(), ["2", "3"]],
		["in a mockEvent()", (hook, begin) => hook.mockEvent(TYPE, hangs(begin)), ["1", "2", "3"]],
		["before a mockEvent()", (hook, begin) => hook.delay(long(begin)).mockEvent(TYPE, changed), ["1", "2", "3"]],
	];

	it.each(
		STREAMS.flatMap((name) => cases.map((entry) => [name, ...entry] as const))
	)("T-101: %s, a rule of init(), %s: the kept proxy sends it on once and in order", async (name, _, addTo, expected) => {
		const { proxy, connect, arrived, returned } = await newLine(name);
		const begun = Promise.withResolvers<void>();
		const session = scenario({ name: "first", components: [proxy] })
			.init((test) => addTo(test.use(proxy).onMessage(TYPE), begun.resolve))
			.session();
		await session.start();
		const send = await connect();
		await send("1");
		await send("2");
		await begun.promise;

		expectPassed(await session.stop());
		await send("3");
		await until(() => arrived.includes("3"));

		expect(arrived).toEqual(expected);
		expect(returned).toEqual([]);
		expectPassed(await run([proxy], empty));
	});

	it.each(STREAMS)("T-101: %s, a hook of a test case, both directions", async (name) => {
		const { proxy, connect, arrived, returned, sendBack } = await newLine(name);
		expectPassed(await run([proxy], empty));
		const send = await connect();
		const [there, back] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
		const slow = testCase("slow", (test) => {
			test
				.use(proxy)
				.onMessage(TYPE)
				.assert(() => there.resolve())
				.delay(LONG);
			test
				.use(proxy)
				.onEvent(TYPE)
				.assert(() => back.resolve())
				.delay(LONG);
			act(test, async () => {
				await Promise.all([send("1"), sendBack("a")]);
				await Promise.all([there.promise, back.promise]);
			});
		});
		expectPassed(await run([proxy], slow));
		await Promise.all([send("2"), sendBack("b")]);
		await until(() => arrived.includes("2") && returned.includes("b"));
		expect([arrived, returned]).toEqual([
			["1", "2"],
			["a", "b"],
		]);
	});

	it.each(STREAMS)("T-101: %s, a finished mockEvent() stays the only answer", async (name) => {
		const { proxy, connect, arrived, returned } = await newLine(name);
		const session = scenario({ name: "first", components: [proxy] })
			.init((test) =>
				test
					.use(proxy)
					.onMessage(TYPE)
					.mockEvent(TYPE, () => ({ id: "mock" }))
			)
			.session();
		await session.start();
		const send = await connect();
		await send("1");
		await until(() => returned.length > 0);
		await session.stop();
		await send("2");
		await until(() => arrived.length > 0);
		expect([arrived, returned]).toEqual([["2"], ["mock"]]);
	});

	it("T-101: a mockEvent() that is ready in the same moment as the end: one answer or the message, never none", async () => {
		const { proxy, connect, arrived, returned } = await newLine("WebSocket");
		let send: ((id: string) => Promise<void>) | undefined;
		// Microtasks by which the end comes after the answer, or before it
		const offsets = Array.from({ length: 81 }, (_, index) => index - 40);
		for (const offset of offsets) {
			const [begun, ready] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
			const answer = async () => {
				begun.resolve();
				await ready.promise;
				return { id: `${offset}` };
			};
			const session = scenario({ name: "S", components: [proxy] })
				.init((test) => test.use(proxy).onMessage(TYPE).mockEvent(TYPE, answer))
				.session();
			await session.start();
			send ??= await connect();
			await send(`${offset}`);
			await begun.promise;
			let ended: Promise<TestResult> | undefined;
			if (offset < 0) ended = session.stop();
			else ready.resolve();
			for (let n = 0; n < Math.abs(offset); n++) await Promise.resolve();
			ended ??= session.stop();
			ready.resolve();
			expectPassed(await ended);
		}
		await send?.("last");
		await until(() => arrived.includes("last"));
		await turns();
		const all = [...arrived, ...returned].filter((id) => id !== "last");
		expect(all.sort()).toEqual(offsets.map(String).sort());
	});

	it.each(STREAMS)("T-101: %s, without lifetime a hook that is cut off sends nothing on", async (name) => {
		const { proxy, connect, arrived } = await newLine(name, {});
		const session = scenario({ name: "first", components: [proxy] }).session();
		await session.start();
		const send = await connect();
		const begun = Promise.withResolvers<void>();
		await session.runTestCase(
			testCase("slow", (test) => {
				test
					.use(proxy)
					.onMessage(TYPE)
					.assert(() => begun.resolve())
					.delay(LONG);
				act(test, async () => {
					await send("1");
					await begun.promise;
				});
			})
		);
		await send("2");
		await until(() => arrived.includes("2"));
		expect(arrived).toEqual(["2"]);
		await session.stop();
	});

	it.each(
		STREAMS
	)("T-101: %s, steady traffic through 10 scenarios: nothing lost, doubled or out of order", async (name) => {
		const { proxy, connect, arrived } = await newLine(name);
		expectPassed(await run([proxy], empty));
		const send = await connect();
		const sent: string[] = [];
		let isOver = false;
		const traffic = (async () => {
			while (!isOver) {
				sent.push(String(sent.length));
				await send(sent[sent.length - 1]);
				await new Promise((done) => setTimeout(done, 1));
			}
		})();
		for (let n = 0; n < 10; n++) {
			const next = scenario({ name: "next", components: [proxy] }).init((test) =>
				test.use(proxy).onMessage(TYPE).delay(3)
			);
			const goal = sent.length + 3;
			expectPassed(
				await next.run(testCase("some traffic", (test) => act(test, () => until(() => sent.length > goal))))
			);
		}
		isOver = true;
		await traffic;
		await until(() => arrived.length >= sent.length);
		expect(arrived).toEqual(sent);
	});
});

const X = { method: "GET", path: "/x" } as const;
interface Api {
	x: { request: { method: "GET"; path: "/x" }; response: { code: 200; body: unknown } };
}

/** A kept proxy, and a backend that answers when the test says so */
async function newHttpLine(isBroken = false) {
	const [reached, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
	const { port, seen } = await startBackend(async (req, res) => {
		reached.resolve();
		await go.promise;
		if (isBroken) req.socket.destroy();
		else res.end("backend");
	});
	const targetAddress = { host: HOST, port };
	const proxy = new Server("proxy", {
		protocol: new HttpProtocol<Api>(),
		listenAddress: ANY_PORT,
		targetAddress,
		...kept,
	});
	const request = () =>
		call({ port: proxy.address.port, path: "/x" }).then(({ status, body }) => ({ status, body: String(body) }));
	return { proxy, request, reached: reached.promise, go: go.resolve, seen };
}

describe("a request inside of a hook when its scenario ends", () => {
	const late = new Error("too late");
	const wrong = () => {
		throw late;
	};
	it.each<[string, (server: Server<HttpProtocol<Api>>, wait: () => Promise<void>) => (test: TestCaseBuilder) => void]>([
		[
			"delay()",
			(server, wait) => (test) =>
				test
					.use(server)
					.onRequest("x", X)
					.delay(() => {
						void wait();
						return LONG;
					}),
		],
		[
			"a check that fails later",
			(server, wait) => (test) =>
				test
					.use(server)
					.onRequest("x", X)
					.assert(() => wait().then(wrong)),
		],
		[
			"a transform() that fails later",
			(server, wait) => (test) =>
				test
					.use(server)
					.onRequest("x", X)
					.transform(() => wait().then(wrong)),
		],
		[
			"a mock that fails later",
			(server, wait) => (test) =>
				test
					.use(server)
					.onRequest("x", X)
					.mockResponse(() => wait().then(wrong)),
		],
		[
			"a check of the response that fails later",
			(server, wait) => (test) =>
				test
					.use(server)
					.onResponse("x", X)
					.assert(() => wait().then(wrong)),
		],
	])("T-102: %s: the kept proxy sends it on once, the next scenario hears nothing of it", async (_, ruleFor) => {
		const { proxy, request, go, seen } = await newHttpLine();
		go();
		const [begun, end] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
		const session = scenario({ name: "first", components: [proxy] })
			.init(
				ruleFor(proxy, () => {
					begun.resolve();
					return end.promise;
				})
			)
			.session();
		await session.start();
		const answer = request();
		await begun.promise;
		expectPassed(await session.stop());

		const next = testCase("next", (test) =>
			act(test, async () => {
				// The other system does not wait for the handler
				expect(await answer).toEqual({ status: 200, body: "backend" });
				end.resolve();
				await turns();
			})
		);
		expectPassed(await run([proxy], next));
		expect(seen).toHaveLength(1);
	});

	it("T-102: gRPC unary: the kept proxy sends it on while the handler still runs", async () => {
		const answers = {
			GetUser: (_: unknown, reply: (error: null, user: object) => void) => reply(null, { user_id: 7 }),
		};
		const backend = await startPlainServer(TEST_PROTO, TEST_SERVICE, answers);
		onTestFinished(backend.stop);
		const proxy = unaryServer("proxy", { ...kept, targetAddress: backend.address });
		const begun = Promise.withResolvers<void>();
		const session = scenario({ name: "first", components: [proxy] })
			.init((test) =>
				test
					.use(proxy)
					.onRequest("GetUser")
					.mockResponse(() => {
						begun.resolve();
						return never();
					})
			)
			.session();
		await session.start();
		const answer = callPlain(addressOf(proxy)(), "GetUser", { user_id: 1 });
		await begun.promise;
		expectPassed(await session.stop());
		expect((await answer).payload).toMatchObject({ user_id: 7 });
	});

	it("T-102: a mock server without a proxy: no warning in the next scenario", async () => {
		const [begun, end] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
		const server = new Server("srv", { protocol: new HttpProtocol<Api>(), listenAddress: ANY_PORT, ...kept });
		const session = scenario({ name: "first", components: [server] })
			.init((test) =>
				test
					.use(server)
					.onRequest("x", X)
					.mockResponse(() => {
						begun.resolve();
						return end.promise.then(wrong);
					})
			)
			.session();
		await session.start();
		const answer = call({ port: server.address.port, path: "/x" });
		await begun.promise;
		await session.stop();
		const next = testCase("next", (test) => {
			test.use(server);
			act(test, async () => {
				end.resolve();
				expect((await answer).status).toBe(404);
			});
		});
		expectPassed(await run([server], next));
	});
});

describe("work from before a scenario", () => {
	it.each([
		"without a hook",
		"with a rule of init()",
		"sent between the scenarios",
	])("T-103: a request %s, which the backend breaks in the next scenario", async (kind) => {
		const { proxy, request, reached, go } = await newHttpLine(true);
		const first = scenario({ name: "first", components: [proxy] });
		if (kind.startsWith("with a")) {
			first.init((test) => {
				test.use(proxy).onRequest("x", X);
				test.use(proxy).onResponse("x", X);
			});
		}
		const session = first.session();
		await session.start();
		if (kind.startsWith("sent")) expectPassed(await session.stop());
		const answer = request();
		await reached;
		if (!kind.startsWith("sent")) expectPassed(await session.stop());

		const breaks = testCase("breaks", (test) =>
			act(test, async () => {
				go();
				expect((await answer).status).toBe(502);
			})
		);
		expectPassed(await run([proxy], breaks));
	});

	it("T-103: a request of the running scenario that the backend breaks still fails it", async () => {
		const { proxy, request, go } = await newHttpLine(true);
		expectPassed(await run([proxy], empty));
		go();
		const result = await run(
			[proxy],
			testCase("breaks", (test) => act(test, request))
		);
		expect(result.testCases[0].failure?.code).toBe("ERR_UPSTREAM");
	});

	it("T-103: the second of two rules of init()", async () => {
		const probe = new Probe("probe", kept);
		const gate = Promise.withResolvers<void>();
		const wrong = () => {
			throw new Error("a rule failed");
		};
		const twoRules = () =>
			scenario({ name: "S", components: [probe] }).init((test) => {
				test.use(probe).on("message", () => gate.promise);
				test.use(probe).on("message", wrong);
			});
		const session = twoRules().session();
		await session.start();
		const work = probe.receive("message");
		await session.stop();
		const receives = testCase("receives", (test) =>
			test.use(probe).run("the old rules go on", () => {
				gate.resolve();
				return work;
			})
		);
		expectPassed(await run([probe], receives));

		// The rules of the running scenario count
		const own = await twoRules().run(
			testCase("own", (test) => test.use(probe).run("a message", () => probe.receive("message")))
		);
		expect(own.testCases[0].error).toContain("a rule failed");
	});

	it("T-103: a message that the backend refuses too late", async () => {
		const { front, asked, go, socket } = await newSlowBackend();
		const session = scenario({ name: "S", components: [front] }).session();
		await session.start();
		const client = await socket();
		client.send(JSON.stringify({ type: TYPE, payload: { id: "1" } }));
		await asked;
		await session.stop();
		const next = testCase("next", (test) =>
			act(test, async () => {
				go();
				await turns();
			})
		);
		expectPassed(await run([front], next));
		// The gate is open, so the error comes in this scenario
		const own = testCase("own", (test) =>
			act(test, async () => {
				client.send(JSON.stringify({ type: TYPE, payload: { id: "2" } }));
				await until(() => front.getUnhandledErrors().length > 0);
			})
		);
		expect((await run([front], own)).testCases[0].failure?.code).toBe("ERR_UPSTREAM");
	});

	it("T-103: a disconnect hook that fails too late", async () => {
		const { proxy } = await newLine("WebSocket");
		const [begun, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
		let failed = false;
		const session = scenario({ name: "S", components: [proxy] })
			.init((test) => {
				test.use(proxy).onConnection("link");
				test.use(proxy).onDisconnect("link", async () => {
					begun.resolve();
					await go.promise;
					failed = true;
					throw new Error("an old hook failed");
				});
			})
			.session();
		await session.start();
		const socket = await openSocket(Number(proxy.address?.port));
		socket.close();
		await begun.promise;
		expectPassed(await session.stop());
		const next = testCase("next", (test) =>
			act(test, async () => {
				go.resolve();
				await until(() => failed);
				await turns();
			})
		);
		expectPassed(await run([proxy], next));
	});

	it("T-103: a connection whose backend is chosen too late", async () => {
		const [asked, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
		const front = await newAddress();
		const targetAddress = async () => {
			asked.resolve();
			await go.promise;
			throw new Error("no backend");
		};
		const proxy = newServer("proxy", front, { targetAddress, ...kept });
		expectPassed(await run([proxy], empty));
		const refused = async () => {
			const socket = await openSocket(front.port);
			return new Promise<void>((resolve) => socket.once("close", () => resolve()));
		};
		const old = refused();
		await asked.promise;
		const next = testCase("next", (test) =>
			act(test, () => {
				go.resolve();
				return old;
			})
		);
		expectPassed(await run([proxy], next));

		const own = await run(
			[proxy],
			testCase("own", (test) => act(test, refused))
		);
		expect(own.testCases[0].failure?.code).toBe("ERR_UPSTREAM");
	});

	it("T-104: a backend that restarts with each scenario, while others call through the kept proxy", async () => {
		const [front, back] = [await newAddress(), await newAddress()];
		const options = { protocol: new HttpProtocol<Api>(), listenAddress: back };
		const backend = new Server("backend", options);
		const proxy = new Server("proxy", { ...options, listenAddress: front, targetAddress: back, ...kept });
		const get = () => call({ port: front.port, path: "/x" });
		const restart = () =>
			scenario({ name: "S", components: [backend, proxy] })
				.init((test) =>
					test
						.use(backend)
						.onRequest("x", X)
						.mockResponse(() => ({ code: 200, body: {} }))
				)
				.run(testCase("own request", (test) => act(test, async () => expect((await get()).status).toBe(200))));
		expectPassed(await restart());

		const refused: string[] = [];
		const seen = new Set<number | undefined>();
		let isOver = false;
		const others = Array.from({ length: 4 }, async () => {
			while (!isOver)
				await get().then(
					({ status }) => seen.add(status),
					(error) => refused.push(String(error))
				);
		});
		for (let n = 0; n < 25; n++) expectPassed(await restart());
		isOver = true;
		await Promise.all(others);
		expect(refused).toEqual([]);
		expect(seen).toContain(200);
	});
});

async function untilLost(feed: Component): Promise<void> {
	await until(() => Reflect.get(feed, "_connection") === undefined);
}

type Socket = Awaited<ReturnType<typeof openSocket>>;

describe("a kept component that begins or ends while something else happens", () => {
	/** A kept client that opens every connection after the first one only when `go` was called */
	async function newFeed() {
		const sockets: Socket[] = [];
		const port = await startWsServer((socket) => {
			sockets.push(socket);
			socket.on("message", () => socket.send(JSON.stringify({ type: "pong", payload: { n: 1 } })));
		});
		const address = { host: HOST, port };
		const [asked, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
		const targetAddress = async (): Promise<Address> => {
			if (sockets.length > 0) {
				asked.resolve();
				await go.promise;
			}
			return address;
		};
		const feed = newClient("feed", address, { targetAddress, autoConnect: true, ...kept });
		const ping = testCase("ping", (test) => {
			test.use(feed).sendMessage("ping", { n: 1 });
			test.use(feed).waitEvent("pong");
		});
		expectPassed(await run([feed], ping));
		return { feed, ping, sockets, asked: asked.promise, go: go.resolve };
	}

	/** It has lost its connection, and a cancelled scenario began to open a new one */
	async function cancelReconnect() {
		const { asked, ...line } = await newFeed();
		const { feed, sockets } = line;
		sockets[0].terminate();

		const cancelled = scenario({ name: "cancelled", components: [feed], stopTimeout: 1 }).session();
		const starting = cancelled.start();
		await asked;
		cancelled.cancel();
		expect(await starting).toBeInstanceOf(Error);
		await cancelled.stop();
		return line;
	}

	it("T-105: a cancel while a kept client connects again: the next scenario waits for the connection", async () => {
		const { feed, ping, sockets, go } = await cancelReconnect();
		const next = scenario({ name: "next", components: [feed] }).run(ping);
		go();
		const result = await next;
		expectPassed(result);
		expect(warningsOf(result.testCases[0])).toEqual(["WARN_KEPT_RECONNECTED"]);
		expect(sockets).toHaveLength(2);
	});

	it("T-105: a cancel while a kept client connects again: stopKept() closes the connection", async () => {
		const { feed, sockets, go } = await cancelReconnect();
		const stopping = stopKept();
		go();
		expect(await stopping).toEqual([]);
		expect(feed.getState()).toBe("stopped");
		await until(() => sockets.every(({ readyState, CLOSED }) => readyState === CLOSED));
	});

	it("T-105: a cancel while a kept client connects again for a test case: stopKept() closes the connection", async () => {
		const { feed, ping, sockets, asked, go } = await newFeed();
		const session = scenario({ name: "S", components: [feed], stopTimeout: 1 }).session();
		await session.start();
		sockets[0].terminate();
		await untilLost(feed);
		const running = session.runTestCase(ping);
		await asked;
		session.cancel();
		await running;
		await session.stop();
		const stopping = stopKept();
		await turns();
		go();
		expect(await stopping).toEqual([]);
		await until(() => sockets.length === 2 && sockets.every(({ readyState, CLOSED }) => readyState === CLOSED));
	});

	it("T-105: the next scenario and stopKept() wait for a component that a cancelled one began to use", async () => {
		const log: string[] = [];
		const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
		const begun = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
		let n = 0;
		const onResume = async () => {
			const own = n++;
			log.push(`begin ${own}`);
			begun[own].resolve();
			await gates[own].promise;
			log.push(`end ${own}`);
		};
		const probe = new Probe("probe", { ...kept, onResume, log });
		const cancel = async (own: number) => {
			const session = scenario({ name: "cancelled", components: [probe], stopTimeout: 1 }).session();
			const starting = session.start();
			await turns();
			if (own === 1) gates[0].resolve();
			await begun[own].promise;
			session.cancel();
			await starting;
			await session.stop();
		};
		expectPassed(await run([probe], empty));
		log.length = 0;
		await cancel(0);
		await cancel(1);
		const stopping = stopKept();
		await turns();
		gates[1].resolve();
		expect(await stopping).toEqual([]);
		expect(log).toEqual(["begin 0", "end 0", "begin 1", "end 1", "probe stopped"]);
	});

	it("T-105: a proxy that could not begin a further scenario is stopped as well", async () => {
		let isWrong = false;
		const targetAddress = () => {
			if (isWrong) throw new Error("no address");
			return ANY_PORT;
		};
		const proxy = new Server("proxy", {
			protocol: new HttpProtocol<Api>(),
			listenAddress: ANY_PORT,
			targetAddress,
			...kept,
		});
		expectPassed(await run([proxy], empty));
		isWrong = true;
		expect((await run([proxy], empty)).error).toContain("no address");
		expect(await stopKept()).toEqual([]);
		expect(proxy.getState()).toBe("stopped");
	});

	describe.each(["had ended", "is open"])("T-106: stopKept() when the connection of a kept client %s", (state) => {
		it.each([
			["at the start of the scenario", async () => {}],
			["one turn after its start", () => nextTurn()],
			["when it has started", turns],
		])("%s: no connection stays, the next scenario works", async (_, wait) => {
			const { feed, ping, sockets, go } = await newFeed();
			go();
			if (state === "had ended") {
				sockets[0].terminate();
				await untilLost(feed);
			}
			const session = scenario({ name: "S", components: [feed] }).session();
			const starting = session.start();
			await wait();
			const stopped = stopKept();
			await starting;
			expect(await stopped).toEqual([]);
			await session.runTestCase(ping);
			await session.stop();
			await stopKept();
			expect(feed.getState()).toBe("stopped");
			await until(() => sockets.every(({ readyState, CLOSED }) => readyState === CLOSED));

			expectPassed(await run([feed], ping));
			expect(sockets.filter(({ readyState, OPEN }) => readyState === OPEN)).toHaveLength(1);
		});
	});

	it("T-106: stopKept() while a scenario still runs", async () => {
		const [stopping, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
		const onStop = () => {
			stopping.resolve();
			return go.promise;
		};
		const probe = new Probe("probe", { ...kept, onStop });
		const session = scenario({ name: "S", components: [probe] }).session();
		await session.start();
		const stopped = stopKept();
		await stopping.promise;
		const ended = session.stop();
		await turns();
		go.resolve();
		expectPassed(await ended);
		expect(await stopped).toEqual([]);
	});

	it("T-107: a function that returns the same address object with another port", async () => {
		const [old, next] = [
			await startBackend((_, res) => res.end("old")),
			await startBackend((_, res) => res.end("new")),
		];
		const target = { host: HOST, port: old.port };
		const proxy = new Server("proxy", {
			protocol: new HttpProtocol<Api>(),
			listenAddress: ANY_PORT,
			targetAddress: () => target,
			...kept,
		});
		expectPassed(await run([proxy], empty));
		target.port = next.port;
		expectPassed(await run([proxy], empty));
		expect(String((await call({ port: proxy.address.port, path: "/" })).body)).toBe("new");
	});

	it.each([
		undefined,
		"run",
	] as const)("T-107: a function that returns an object with getters, lifetime %s", async (lifetime) => {
		const { port } = await startBackend((_, res) => res.end("backend"));
		class Service {
			get host() {
				return HOST;
			}
			get port() {
				return port;
			}
		}
		const proxy = new Server("proxy", {
			protocol: new HttpProtocol<Api>(),
			listenAddress: ANY_PORT,
			targetAddress: () => new Service(),
			lifetime,
		});
		const get = testCase("get", (test) => {
			test.use(proxy);
			act(test, async () =>
				expect(String((await call({ port: proxy.address.port, path: "/x" })).body)).toBe("backend")
			);
		});
		expectPassed(await run([proxy], get));
	});

	it("T-107: a request that comes while the proxy moves to another backend", async () => {
		const [reached, answer, moving, moved] = Array.from({ length: 4 }, () => Promise.withResolvers<void>());
		const old = await startBackend(async (_, res) => {
			reached.resolve();
			await answer.promise;
			res.end("old");
		});
		const next = await startBackend((_, res) => res.end("new"));
		let { port } = old;
		class SlowProtocol extends HttpProtocol<Api> {
			override async createClient(config: ClientProtocolConfig) {
				if (config.targetAddress.port === next.port) {
					moving.resolve();
					await moved.promise;
				}
				return super.createClient(config);
			}
		}
		const proxy = new Server("proxy", {
			protocol: new SlowProtocol(),
			listenAddress: ANY_PORT,
			targetAddress: () => ({ host: HOST, port }),
			...kept,
		});
		expectPassed(await run([proxy], empty));
		({ port } = next);
		const second = run([proxy], empty);
		await moving.promise;
		const late = call({ port: proxy.address.port, path: "/" });
		await reached.promise;
		moved.resolve();
		expectPassed(await second);
		answer.resolve();
		expect(String((await late).body)).toBe("old");
	});
});
