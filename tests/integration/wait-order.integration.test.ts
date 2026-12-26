/**
 * Every wait step accepts what arrived before it began, unless it has `strictOrder: true`.
 */

import { setTimeout as sleep } from "node:timers/promises";
import {
	type AsyncClient,
	type AsyncServer,
	Client,
	HttpProtocol,
	Publisher,
	Server,
	Subscriber,
	scenario,
	type TestCaseBuilder,
	type TestCaseResult,
	testCase,
} from "testurio";
import type { Component } from "testurio/internal";
import { describe, expect, it } from "vitest";
import {
	type AsyncTestProtocol,
	newAddress,
	newChain,
	newClient,
	newPair,
	newServer,
	PROTOCOLS,
	runAll,
} from "../helpers/async-pairs";
import { errorOf } from "../helpers/clean-end";
import { call, HOST } from "../helpers/http-peers";
import { pause } from "../helpers/pause";
import { act, runCase } from "../helpers/run-case";
import { FakeMQAdapter } from "../mocks/fakeMQAdapter";

const G = { method: "GET", path: "/g" } as const;
/** Long enough for everything to arrive before the wait begins */
const EARLY = 60;

function httpPair() {
	const server = new Server("mock", { protocol: new HttpProtocol(), listenAddress: { host: HOST, port: 0 } });
	const client = new Client("api", { protocol: new HttpProtocol(), targetAddress: () => server.address });
	return { server, client, components: [server, client] };
}

type Strict = { strictOrder?: boolean };

interface Early {
	/** Declares steps whose last one is the wait for something that has arrived */
	build(test: TestCaseBuilder, options: Strict, seen: unknown[]): void;
	components: Component[];
}

const EARLY_ARRIVALS: Record<string, () => Promise<Early>> = {
	"Server.waitRequest": async () => {
		const { server, client, components } = httpPair();
		return {
			components,
			build: (test, options, seen) => {
				test.use(client).request("g", G).onResponse();
				pause(test, EARLY);
				test
					.use(server)
					.waitRequest("g", { ...G, ...options })
					.assert(({ path }) => seen.push(path) > 0)
					.mockResponse(() => ({ code: 200 }));
			},
		};
	},
	"Server.waitRequest of a proxy": async () => {
		const { server, client, components } = httpPair();
		const proxy = new Server("proxy", {
			protocol: new HttpProtocol(),
			listenAddress: { host: HOST, port: 0 },
			targetAddress: () => server.address,
		});
		const caller = new Client("caller", { protocol: new HttpProtocol(), targetAddress: () => proxy.address });
		return {
			components: [...components, proxy, caller],
			build: (test, options, seen) => {
				test.use(client);
				test
					.use(server)
					.onRequest("g", G)
					.mockResponse(() => ({ code: 200 }));
				test.use(caller).request("g", G).onResponse();
				pause(test, EARLY);
				test
					.use(proxy)
					.waitRequest("g", { ...G, ...options })
					.assert(({ path }) => seen.push(path) > 0);
			},
		};
	},
	"Client.waitResponse": async () => {
		const { server, client, components } = httpPair();
		return {
			components,
			build: (test, options, seen) => {
				test
					.use(server)
					.onRequest("g", G)
					.mockResponse(() => ({ code: 200 }));
				const api = test.use(client);
				api.request("g", G);
				pause(test, EARLY);
				api.waitResponse("g", options).assert(({ code }) => seen.push(code) > 0);
			},
		};
	},
	"AsyncClient.waitEvent": async () => {
		const { server, client } = await newPair();
		return {
			components: [server, client],
			build: (test, options, seen) => {
				test
					.use(server)
					.onMessage("ping")
					.mockEvent("pong", ({ n }) => ({ n }));
				test.use(client).connect();
				test.use(client).sendMessage("ping", { n: 1 });
				pause(test, EARLY);
				test
					.use(client)
					.waitEvent("pong", options)
					.assert(({ n }) => seen.push(n) > 0);
			},
		};
	},
	"AsyncClient.waitDisconnect": async () => {
		const { server, client } = await newPair();
		return {
			components: [server, client],
			build: (test, options, seen) => {
				test.use(server).onConnection("l");
				test.use(client).connect();
				test.use(server).disconnect("l");
				pause(test, EARLY);
				test
					.use(client)
					.waitDisconnect(options)
					.assert(() => seen.push("end") > 0);
			},
		};
	},
	"AsyncServer.waitMessage": async () => {
		const { server, client } = await newPair();
		return {
			components: [server, client],
			build: (test, options, seen) => {
				test.use(client).connect();
				test.use(client).sendMessage("ping", { n: 1 });
				pause(test, EARLY);
				test
					.use(server)
					.waitMessage("ping", options)
					.assert(({ n }) => seen.push(n) > 0);
			},
		};
	},
	"AsyncServer.waitMessage of a proxy": async () => {
		const { backend, proxy, client } = await newChain();
		return {
			components: [backend, proxy, client],
			build: (test, options, seen) => {
				test
					.use(backend)
					.onMessage("ping")
					.mockEvent("pong", ({ n }) => ({ n }));
				test.use(client).connect();
				test.use(client).sendMessage("ping", { n: 1 });
				test.use(client).waitEvent("pong");
				test
					.use(proxy)
					.waitMessage("ping", options)
					.assert(({ n }) => seen.push(n) > 0);
			},
		};
	},
	"AsyncServer.waitEvent": async () => {
		const { backend, proxy, client } = await newChain();
		return {
			components: [backend, proxy, client],
			build: (test, options, seen) => {
				test
					.use(backend)
					.onMessage("ping")
					.mockEvent("pong", ({ n }) => ({ n }));
				test.use(client).connect();
				test.use(client).sendMessage("ping", { n: 1 });
				test.use(client).waitEvent("pong");
				test
					.use(proxy)
					.waitEvent("pong", options)
					.assert(({ n }) => seen.push(n) > 0);
			},
		};
	},
	"AsyncServer.waitConnection": async () => {
		const { server, client } = await newPair();
		return {
			components: [server, client],
			build: (test, options, seen) => {
				test.use(client).connect();
				pause(test, EARLY);
				test
					.use(server)
					.waitConnection("l", options)
					.assert(() => seen.push("open") > 0);
			},
		};
	},
	"AsyncServer.waitDisconnect": async () => {
		const { server, client } = await newPair();
		return {
			components: [server, client],
			build: (test, options, seen) => {
				test.use(server).onConnection("l");
				test.use(client).connect();
				test.use(client).disconnect();
				pause(test, EARLY);
				test
					.use(server)
					.waitDisconnect("l", options)
					.assert(() => seen.push("end") > 0);
			},
		};
	},
	"Subscriber.waitMessage": async () => {
		const { subscriber, publisher } = queues();
		return {
			components: [subscriber, publisher],
			build: (test, options, seen) => {
				test.use(publisher).publish("orders", { id: 1 });
				pause(test, EARLY);
				test
					.use(subscriber)
					.waitMessage("orders", options)
					.assert(({ topic }) => seen.push(topic) > 0);
			},
		};
	},
	"Subscriber.waitMessageFrom": async () => {
		const { subscriber, publisher } = queues();
		return {
			components: [subscriber, publisher],
			build: (test, options, seen) => {
				test.use(publisher).publish("orders", { id: 1 });
				pause(test, EARLY);
				test
					.use(subscriber)
					.waitMessageFrom(["bills", "orders"], options)
					.assert(({ topic }) => seen.push(topic) > 0);
			},
		};
	},
};

function queues() {
	const adapter = new FakeMQAdapter();
	return { subscriber: new Subscriber("queue", { adapter }), publisher: new Publisher("out", { adapter }) };
}

async function runEarly(name: string, options: Strict): Promise<{ result: TestCaseResult; seen: unknown[] }> {
	const { components, build } = await EARLY_ARRIVALS[name]();
	const seen: unknown[] = [];
	return { result: await runCase(components, (test) => build(test, options, seen)), seen };
}

describe("T-FC-01: an arrival before its wait step", () => {
	it.each(Object.keys(EARLY_ARRIVALS))("%s() accepts it and runs its handlers once", async (name) => {
		for (const options of [{}, { strictOrder: false }]) {
			const { result, seen } = await runEarly(name, options);
			expect(result.passed, result.error).toBe(true);
			expect(seen).toHaveLength(1);
		}
	});

	it.each(Object.keys(EARLY_ARRIVALS))("%s() with strictOrder is an error", async (name) => {
		const { result } = await runEarly(name, { strictOrder: true });
		expect(result.failure?.code).toBe("ERR_STRICT_ORDER");
		const method = /\.(\w+)/.exec(name)?.[1].replace("waitMessageFrom", "waitMessage");
		expect(result.error).toMatch(
			new RegExp(`arrived \\d+ ms before ${method}\\(\\) of .* started, and the step has strictOrder: true\\.`)
		);
		expect(result.error).toContain(`Fix: remove strictOrder to accept it, or move ${method}() directly after the step`);
		expect(result.error).not.toMatch(/use on[A-Z]/);
	});

	it("a step that waits already is not too late, also with strictOrder", async () => {
		const { server, client, components } = httpPair();
		const result = await runCase(components, (test) => {
			test
				.use(server)
				.onRequest("g", G)
				.delay(50)
				.mockResponse(() => ({ code: 200 }));
			test.use(client).request("g", G);
			test.use(client).waitResponse("g", { strictOrder: true });
		});
		expect(result.passed, result.error).toBe(true);
	});

	it("with a matcher strictOrder holds as well", async () => {
		const { server, client } = await newPair();
		const result = await runAll(
			[server, client],
			testCase("t", (test) => {
				test.use(client).connect();
				test.use(client).sendMessage("ping", { n: 1 });
				pause(test, EARLY);
				test.use(server).waitMessage("ping", { matcher: ({ n }) => n === 1, strictOrder: true });
			})
		);
		expect(result.testCases[0].failure?.code).toBe("ERR_STRICT_ORDER");
	});

	it("waitResponse() finds its request by the trace id in the options", async () => {
		const { server, client, components } = httpPair();
		const result = await runCase(components, (test) => {
			test
				.use(server)
				.onRequest("g", G)
				.mockResponse(({ query }) => ({ code: 200, body: query }));
			const api = test.use(client);
			api.request("g", { ...G, query: { n: 1 } }, "one");
			api.request("g", { ...G, query: { n: 2 } }, "two");
			api.waitResponse("g", { traceId: "two" }).assert(({ body }) => JSON.stringify(body) === '{"n":"2"}');
			api.waitResponse("g", "one").assert(({ body }) => JSON.stringify(body) === '{"n":"1"}');
		});
		expect(result.passed, result.error).toBe(true);
	});
});

describe("T-FC-02: what the system gets before the step begins", () => {
	it("the real answer of the mock, at once", async () => {
		const { server } = httpPair();
		const times: number[] = [];
		let body = "";
		const result = await runCase([server], (test) => {
			act(test, async () => {
				const start = performance.now();
				body = (await call({ port: server.address.port, path: "/g" })).body.toString();
				times.push(performance.now() - start);
				await sleep(300);
			});
			test
				.use(server)
				.waitRequest("g", G)
				.mockResponse(({ path }) => ({ code: 200, body: { path } }));
		});
		expect(result.passed, result.error).toBe(true);
		expect(body).toBe('{"path":"/g"}');
		expect(times[0]).toBeLessThan(250);
	});

	it("an event of a proxy goes on to the client at once", async () => {
		const { result } = await runEarly("AsyncServer.waitEvent", {});
		expect(result.passed, result.error).toBe(true);
	});

	it.each([
		false,
		true,
	])("a failed check of an early request belongs to its step, strictOrder: %s", async (strictOrder) => {
		const { server, components, client } = httpPair();
		const result = await runCase(components, (test) => {
			test.use(client).request("g", G);
			pause(test, EARLY);
			test
				.use(server)
				.waitRequest("g", { ...G, strictOrder })
				.assert("is a POST", ({ method }) => method === "POST")
				.mockResponse(() => ({ code: 200 }));
		});
		// The failed check says more than the order
		expect(result.error).toContain("Assertion failed: is a POST");
		expect(result.failure?.step).toBe(3);
	});
});

describe("T-FC-03: one arrival for one step", () => {
	it("two steps with one request: the second one names the first one", async () => {
		const { server, client, components } = httpPair();
		const answer = () => ({ code: 200 });
		const result = await runCase(components, (test) => {
			test.use(client).request("g", G).onResponse();
			test.use(server).waitRequest("g", G).mockResponse(answer);
			test.use(server).waitRequest("g", G).timeout(50).mockResponse(answer);
		});
		expect(result.failure).toMatchObject({ code: "ERR_WAIT_TIMEOUT", step: 4 });
	});

	it("two steps get two equal calls in the order of their arrival", async () => {
		const { server, client, components } = httpPair();
		const seen: unknown[] = [];
		const result = await runCase(components, (test) => {
			for (const n of [1, 2])
				test
					.use(client)
					.request("g", { ...G, query: { n } })
					.onResponse()
					.assert(({ code }) => code === 200 + n);
			for (const step of [1, 2])
				test
					.use(server)
					.waitRequest("g", G)
					.mockResponse(({ query }) => {
						seen.push([step, query?.n]);
						return { code: 200 + step };
					});
		});
		expect(result.passed, result.error).toBe(true);
		expect(seen).toEqual([
			[1, "1"],
			[2, "2"],
		]);
	});

	it("T-FC-07: two calls at the same time and the waits in one order, 20 runs", async () => {
		for (let run = 0; run < 20; run++) {
			const { server } = httpPair();
			const result = await runCase([server], (test) => {
				act(test, async () => {
					const send = (path: string) => call({ port: server.address.port, path });
					const answers = await Promise.all([send("/stock"), send("/payment")]);
					expect(answers.map(({ status }) => status)).toEqual([201, 202]);
				});
				const mock = test.use(server);
				mock.waitRequest("payment", { method: "GET", path: "/payment" }).mockResponse(() => ({ code: 202 }));
				mock.waitRequest("stock", { method: "GET", path: "/stock" }).mockResponse(() => ({ code: 201 }));
			});
			expect(result.passed, result.error).toBe(true);
		}
	});
});

type Pair = { server: AsyncServer<AsyncTestProtocol>; client: AsyncClient<AsyncTestProtocol> };

describe.each(PROTOCOLS)("T-FC-04: the end of a connection over %s", (protocol) => {
	type Wait = (test: TestCaseBuilder, pair: Pair) => { timeout(ms: number): unknown };

	it.each<[string, Wait, string]>([
		["AsyncClient", (test, { client }) => test.use(client).waitDisconnect(), "ERR_WAIT_TIMEOUT"],
		// It knows that the connection with this name has ended, so it says so at once
		["AsyncServer", (test, { server }) => test.use(server).waitDisconnect("l"), "ERR_NOT_CONNECTED"],
	])("one ending is for one waitDisconnect() of %s", async (_, wait, code) => {
		const { server, client } = await newPair(protocol);
		const result = await runAll(
			[server, client],
			testCase("t", (test) => {
				test.use(server).onConnection("l");
				test.use(client).connect();
				test.use(server).disconnect("l");
				wait(test, { server, client }).timeout(1000);
				wait(test, { server, client }).timeout(50);
			})
		);
		expect(result.testCases[0].failure).toMatchObject({ code, step: 5 });
		if (code === "ERR_WAIT_TIMEOUT") expect(errorOf(result)).toContain('"end of the connection" (1)');
	});

	it("every connection has its own ending", async () => {
		const address = await newAddress();
		const server = newServer("srv", address);
		const clients = [newClient("one", address), newClient("two", address)];
		const result = await runAll(
			[server, ...clients],
			testCase("two endings", (test) => {
				for (const [index, client] of clients.entries()) {
					test.use(server).onConnection(`l${index}`);
					test.use(client).connect();
					test.use(client).disconnect();
				}
				for (const index of clients.keys()) test.use(server).waitDisconnect(`l${index}`).timeout(1000);
				for (const client of clients) test.use(client).waitDisconnect().timeout(1000);
			})
		);
		expect(result.passed, errorOf(result)).toBe(true);
	});
});

describe("T-FC-05: what arrived before the test case", () => {
	it.each([
		[undefined, "ERR_WAIT_TIMEOUT"],
		[true, "ERR_STRICT_ORDER"],
	])("an open connection does not count for waitConnection(), strictOrder: %s", async (strictOrder, code) => {
		const address = await newAddress();
		const server = newServer("srv", address);
		const client = newClient("cli", address, { autoConnect: true });
		const result = await runAll(
			[server, client],
			testCase("t", (test) => {
				test.use(client);
				test.use(server).waitConnection("l", { strictOrder }).timeout(100);
			})
		);
		expect(result.testCases[0].failure?.code).toBe(code);
		if (!strictOrder) {
			expect(errorOf(result)).toContain(
				'was open before the test case. Let a step of the test case connect, or use onConnection("l")'
			);
		}
	});

	it("a message, a request and a queue message of an earlier test case", async () => {
		const pair = await newPair();
		const { server, client } = httpPair();
		const { subscriber, publisher } = queues();
		const result = await scenario({
			name: "s",
			components: [pair.server, pair.client, server, client, subscriber, publisher],
		}).run([
			testCase("first", (test) => {
				test
					.use(server)
					.onRequest("g", G)
					.mockResponse(() => ({ code: 200 }));
				test.use(client).request("g", G).onResponse();
				test.use(pair.server).onMessage("ping");
				test.use(pair.client).connect();
				test.use(pair.client).sendMessage("ping", { n: 1 });
				test.use(publisher).publish("orders", {});
				pause(test, EARLY);
			}),
			...[
				testCase("request", (test) => test.use(server).waitRequest("g", G).timeout(30)),
				testCase("message", (test) => test.use(pair.server).waitMessage("ping").timeout(30)),
				testCase("queue", (test) => test.use(subscriber).waitMessage("orders").timeout(30)),
			],
		]);
		expect(result.testCases.map(({ failure }) => failure?.code)).toEqual([
			undefined,
			"ERR_WAIT_TIMEOUT",
			"ERR_WAIT_TIMEOUT",
			"ERR_WAIT_TIMEOUT",
		]);
	});
});
