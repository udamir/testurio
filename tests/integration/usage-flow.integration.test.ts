/**
 * Mistakes in the use of a running scenario: no hang, no silent pass, nothing left running.
 */

import type { EventEmitter } from "node:events";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import { WebSocketProtocol } from "@testurio/protocol-ws";
import { AllureReporter } from "@testurio/reporter-allure";
import {
	AsyncClient,
	AsyncServer,
	Client,
	type Codec,
	ConsoleReporter,
	DataSource,
	HttpProtocol,
	JsonReporter,
	Server,
	SilentReporter,
	scenario,
	type TestCaseBuilder,
	testCase,
} from "testurio";
import type { Component } from "testurio/internal";
import { afterEach, describe, expect, it, vi } from "vitest";
import { errorOf, expectCleanEnd } from "../helpers/clean-end";
import { getFreePort } from "../helpers/free-port";
import { Probe } from "../helpers/probe-component";
import { createFakeAdapter } from "../mocks/fakeDSAdapter";

interface Api {
	get: { request: { method: "GET"; path: "/x" }; response: { code: 200; body: { n: number } } };
}
interface Chat {
	clientMessages: { ping: { n: number } };
	serverMessages: { pong: { n: number }; news: { n: number } };
}

const GET = { method: "GET", path: "/x" } as const;
const never = () => new Promise<never>(() => {});
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function httpServer(name: string, port: number, target?: number): Server<HttpProtocol<Api>> {
	return new Server(name, {
		protocol: new HttpProtocol<Api>(),
		listenAddress: { host: "127.0.0.1", port },
		...(target !== undefined && { targetAddress: { host: "localhost", port: target } }),
	});
}

function httpClient(name: string, port: number): Client<HttpProtocol<Api>> {
	return new Client(name, { protocol: new HttpProtocol<Api>(), targetAddress: { host: "127.0.0.1", port } });
}

async function chatPair(codec?: Codec) {
	const address = { host: "127.0.0.1", port: await getFreePort() };
	return {
		server: new AsyncServer("srv", { protocol: new WebSocketProtocol<Chat>(), listenAddress: address }),
		client: new AsyncClient("cli", {
			protocol: new WebSocketProtocol<Chat>({ codec }),
			targetAddress: address,
			autoConnect: true,
		}),
	};
}

const works = (probe: Probe, name = "works") => testCase(name, (test) => test.use(probe).run("work", () => wait(20)));

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("run()", () => {
	it("T-USE-08: rejects while the scenario is running", async () => {
		const probe = new Probe("p");
		const run = scenario({ name: "busy", components: [probe] });

		const first = run.run(works(probe));
		await expect(run.run(works(probe))).rejects.toMatchObject({
			code: "ERR_SCENARIO_RUNNING",
			message: expect.stringMatching(/^Scenario "busy" is already running\.\n/),
		});

		expect((await first).passed).toBe(true);
		expect((await run.run(works(probe))).passed).toBe(true);
	});

	it("T-USE-09: names the place in its own scenario from which it was called", async () => {
		const port = await getFreePort();
		const db = new DataSource("db", { adapter: createFakeAdapter() });
		const [server, client] = [httpServer("srv", port), httpClient("cli", port)];
		const errors: string[] = [];
		const run = scenario({ name: "outer", components: [db, server, client] });
		const again = async () => {
			await run.run().catch((error: Error) => errors.push(error.message.split("\n")[0]));
		};
		run.addReporter({ name: "nested", onTestCaseComplete: again });

		const result = await run.run(
			testCase("t", (test) => {
				test.use(db).exec("seed", again);
				test.use(client).request("get", GET);
				test
					.use(server)
					.onRequest("get", GET)
					.mockResponse(async () => {
						await again();
						return { code: 200, body: { n: 1 } };
					});
				test
					.use(client)
					.onResponse("get")
					.assert(({ body }) => body.n === 1);
			})
		);

		expect(result.passed, errorOf(result)).toBe(true);
		expect(errors).toEqual([
			'Scenario "outer" is already running and run() was called from inside its step 1 exec "seed".',
			'Scenario "outer" is already running and run() was called from inside its step 3 onRequest("get"), in mockResponse().',
			'Scenario "outer" is already running and run() was called from inside its onTestCaseComplete() of reporter "nested".',
		]);
		expectCleanEnd(db, server, client);
	});

	it("T-USE-10: may run another scenario inside a step", async () => {
		const [outer, inner] = [new Probe("p"), new Probe("p")];
		let nested = false;

		const result = await scenario({ name: "outer", components: [outer] }).run(
			testCase("t", (test) => {
				test.use(outer).run("nested", async () => {
					nested = (await scenario({ name: "inner", components: [inner] }).run(works(inner))).passed;
				});
			})
		);

		expect([result.passed, nested]).toEqual([true, true]);
		expectCleanEnd(outer, inner);
	});

	it("T-USE-11: does not share a component with another running scenario", async () => {
		const server = httpServer("srv", await getFreePort());
		const probe = new Probe("p");
		const create = (name: string) => scenario({ name, components: [server, probe] });

		const [first, second] = await Promise.all([create("a").run(works(probe)), create("b").run(works(probe))]);

		expect(first.passed, first.error).toBe(true);
		expect(second.testCases[0].failure?.code).toBe("ERR_COMPONENT_IN_USE");
		expect(second.error).toMatch(
			/^Server "srv" of scenario "b" is in use by scenario "a", which is still running\.\n {2}Fix: /
		);
		expect((await create("b").run(works(probe))).passed).toBe(true);
		expectCleanEnd(server, probe);
	});

	it("T-USE-12: runs one TestCase object as often as it is given", async () => {
		const probe = new Probe("p");
		const same = testCase("same", (test) => {
			test.use(probe).on("event");
			test.use(probe).run("work", () => wait(20));
		});
		const create = (name: string) => scenario({ name, components: [new Probe("other")] });

		const result = await scenario({ name: "s", components: [probe] }).run([same, same], same);

		expect(result.passed).toBe(true);
		expect(new Set(result.testCases.map(({ testCaseId }) => testCaseId)).size).toBe(3);
		expect(result.warnings).toMatchObject([{ code: "WARN_DUPLICATE_TEST_NAME", details: { count: 3 } }]);

		const local = testCase("local", (test) => test.use(new Probe("own")).run("work", () => wait(20)));
		const both = await Promise.all([create("a").run(local), create("b").run(local)]);
		expect(both.map(({ passed }) => passed)).toEqual([true, true]);
	});

	it("T-USE-21: init(), stop() and addReporter() during a run apply to the next one", async () => {
		const probe = new Probe("p");
		const reporter = new SilentReporter();
		const run = scenario({ name: "s", components: [probe] });
		const changing = testCase("t", (test) => {
			test.use(probe).run("change", () => {
				run.init((init) => init.use(probe).run("init"));
				run.stop((stop) => stop.use(probe).run("stop"));
				run.addReporter(reporter);
			});
		});

		await run.run(changing);
		expect(probe.log).toEqual(["p started", "change", "p stopped"]);
		expect(reporter.getResults()).toEqual([]);

		await run.run(works(probe));
		expect(probe.log.slice(3)).toEqual(["p started", "init", "work", "stop", "p stopped"]);
		expect(reporter.getResults()).toHaveLength(1);
	});
});

describe("functions with steps", () => {
	it("T-USE-15: that return a promise fail the test case, init() or stop()", async () => {
		const unhandled = vi.fn();
		process.on("unhandledRejection", unhandled);
		const probe = new Probe("p");
		const create = () => scenario({ name: "s", components: [probe] });
		// As the compiler emits an async function for an old target
		const late = (end: () => Promise<unknown>) => (test: TestCaseBuilder) => {
			test.use(probe).run("early");
			return end() as unknown as undefined;
		};

		for (const end of [() => Promise.resolve(), () => Promise.reject(new Error("lost"))]) {
			for (const test of [
				testCase("t", late(end)),
				testCase("t", () => {}).before(late(end)),
				testCase("t", () => {}).after(late(end)),
			]) {
				const result = await create().run(test);
				expect(result.testCases[0].failure?.code).toBe("ERR_ASYNC_BUILDER");
			}
			const init = await create().init(late(end)).run(works(probe));
			expect(init.error).toMatch(/^The function given to init\("s"\) returned a promise\./);
			const stop = await create().stop(late(end)).run(works(probe));
			expect(stop.testCases[0].passed).toBe(true);
			expect(stop.error).toMatch(/^The function given to stop\("s"\) returned a promise\./);
		}
		await wait(20);
		process.off("unhandledRejection", unhandled);

		expect(unhandled).not.toHaveBeenCalled();
		expectCleanEnd(probe);
	});

	it("T-USE-18: that throw keep their text, get the phase, and the clean-up runs", async () => {
		const probe = new Probe("p");
		const fail = (): never => {
			throw new Error("typo");
		};
		const create = () => scenario({ name: "s", components: [probe] });
		const clean = (test: TestCaseBuilder) => test.use(probe).run("clean");
		const errors: string[] = [];

		for (const test of [
			testCase("t", fail).after(clean),
			testCase("t", () => {})
				.before(fail)
				.after(clean),
			testCase("t", () => {}).after((test) => {
				clean(test);
				fail();
			}),
		]) {
			probe.log.length = 0;
			errors.push(errorOf(await create().run(test)));
			expect(probe.log).toEqual(["p started", "clean", "p stopped"]);
		}

		expect(errors).toEqual([
			'typo\n  At: test case "t", testCase()',
			'typo\n  At: test case "t", before()',
			'typo\n  At: test case "t", after()',
		]);
		expect((await create().init(fail).run(works(probe))).error).toBe(
			'init() of scenario "s" failed in the function given to it: typo'
		);
		expect((await create().stop(fail).run(works(probe))).error).toBe(
			'stop() of scenario "s" failed in the function given to it: typo'
		);
		expectCleanEnd(probe);
	});

	it("T-USE-19: declare nothing after they have returned, also when the error is caught", async () => {
		const port = await getFreePort();
		const [server, client] = [httpServer("srv", port), httpClient("cli", port)];
		const chat = await chatPair();
		const attempts: Array<[string, (test: TestCaseBuilder) => unknown]> = [
			['request("get")', (test) => test.use(client).request("get", GET)],
			['use("cli")', (test) => test.use(client)],
			['use("new")', (test) => test.use(new Probe("new"))],
		];

		for (const [call, attempt] of attempts) {
			const thrown: unknown[] = [];
			const result = await scenario({ name: "s", components: [server, client] }).run(
				testCase("t", (test) => {
					const steps = test.use(client);
					steps.request("get", GET);
					test
						.use(server)
						.onRequest("get", GET)
						.mockResponse(() => {
							try {
								if (call.startsWith("request")) steps.request("get", GET);
								else attempt(test);
							} catch (error) {
								thrown.push(error);
							}
							return { code: 200, body: { n: 1 } };
						});
					steps.onResponse("get");
				})
			);

			expect(thrown).toMatchObject([{ code: "ERR_STEP_ADDED_LATE" }]);
			expect(errorOf(result)).toMatch(/^\w+\("\w+"\) was called while test case "t" was already running\./);
			expect(errorOf(result)).toContain(`${call} was called`);
			expect(result.testCases[0].failure?.code).toBe("ERR_STEP_ADDED_LATE");
		}

		const result = await scenario({ name: "s", components: [chat.server, chat.client] }).run(
			testCase("t", (test) => {
				const steps = test.use(chat.client);
				steps.sendMessage("ping", { n: 1 });
				test
					.use(chat.server)
					.onMessage("ping")
					.mockEvent("pong", () => {
						steps.waitEvent("pong");
						return { n: 1 };
					});
				steps.waitEvent("pong").timeout(100);
			})
		);
		expect(errorOf(result)).toContain('waitEvent("pong") was called while test case "t" was already running.');
	});
});

describe("addresses", () => {
	it("T-USE-29: proxies in a ring are found before anything starts", async () => {
		const [a, b, c] = [await getFreePort(), await getFreePort(), await getFreePort()];
		const chat = (name: string, port: number, target: number) =>
			new AsyncServer(name, {
				protocol: new WebSocketProtocol<Chat>(),
				listenAddress: { host: "127.0.0.1", port },
				targetAddress: { host: "localhost", port: target },
			});
		const rings = [
			[httpServer("a", a, b), httpServer("b", b, a)],
			[httpServer("a", a, b), httpServer("b", b, c), httpServer("c", c, a)],
			[chat("a", a, b), chat("b", b, a)],
			[chat("a", a, b), chat("b", b, c), chat("c", c, a)],
		];

		for (const components of rings) {
			const probe = new Probe("p");
			const result = await scenario({ name: "ring", components: [...components, probe] }).run(works(probe));

			expect(result.testCases[0].failure?.code).toBe("ERR_PROXY_LOOP");
			expect(result.error).toContain(components.map(({ name }) => `${name} (127.0.0.1:`)[1]);
			expect(components.map((component) => component.getState())).toEqual(components.map(() => "created"));
			expect(probe.log).toEqual([]);
		}
	});

	it("T-USE-31: a port in use is named, and who uses it", async () => {
		const other = createServer();
		const port = await getFreePort();
		await new Promise<void>((resolve) => other.listen(port, "127.0.0.1", resolve));
		const probe = new Probe("p");
		const run = (...components: Server<HttpProtocol<Api>>[]) =>
			scenario({ name: "s", components: [...components, probe] }).run(works(probe));

		const foreign = await run(httpServer("srv", port));
		await new Promise((resolve) => other.close(resolve));
		const own = await run(httpServer("one", port), httpServer("two", port));
		const chosen = await run(httpServer("one", 0), httpServer("two", 0));

		for (const result of [foreign, own]) {
			expect(result.testCases[0].failure?.code).toBe("ERR_COMPONENT_START");
			expect(result.error).toMatch(new RegExp(`could not start on 127\\.0\\.0\\.1:${port}: .*EADDRINUSE`));
		}
		expect(foreign.error).toContain("listen on port 0");
		expect(own.error).toMatch(/Server "(one|two)" of this scenario listens there/);
		expect(chosen.passed, chosen.error).toBe(true);
		expectCleanEnd(probe);
	});
});

describe("what never ends", () => {
	it("T-USE-67: a wait without its message tells what arrived instead", async () => {
		const { server, client } = await chatPair();
		const create = (timeout?: number) => scenario({ name: "s", components: [server, client], timeout });
		const waiting = testCase("waits", (test) => {
			const [srv, cli] = [test.use(server), test.use(client)];
			for (let n = 1; n <= 5; n++) {
				cli.sendMessage("ping", { n });
				srv.waitMessage("ping", { matcher: (ping) => ping.n === n });
				srv.broadcast("news", { n });
			}
			cli.waitEvent("pong", { matcher: ({ n }) => n === 1 });
		});

		const byDefault = await create().run(waiting);
		const limited = await create(300).run(waiting);

		for (const result of [byDefault, limited]) {
			expect(errorOf(result)).toContain('event "pong"');
			expect(errorOf(result)).toContain('Arrived instead: "news" (5)');
		}
		expect(errorOf(byDefault)).toMatch(/^Timeout after 5000ms: AsyncClient "cli" waited for event "pong"/);
		expect(errorOf(limited)).toMatch(/^Test case "waits" did not finish within 300 ms\. It was in waitEvent\("pong"\)/);
	}, 15_000);

	it("T-USE-70: a function that hangs is named when the time is over", async () => {
		const db = new DataSource("db", { adapter: createFakeAdapter() });
		const probe = new Probe("p");
		const run = async (components: Component[], build: (test: TestCaseBuilder) => void) => {
			const config = { name: "s", components, timeout: 200, stopTimeout: 500 };
			const { testCases } = await scenario(config).run(testCase("t", build));
			expect(testCases[0].failure?.code, testCases[0].error).toBe("ERR_TEST_TIMEOUT");
			return testCases[0].error;
		};

		const predicate = await run([db], (test) => {
			test
				.use(db)
				.exec("read", async () => 1)
				.assert(never);
		});
		expect(predicate).toContain('the function given to assert() of step 1 exec "read"');

		for (const handler of ["transform", "mockResponse"] as const) {
			const port = await getFreePort();
			const [server, client] = [httpServer("srv", port), httpClient("cli", port)];
			const error = await run([server, client], (test) => {
				test.use(client).request("get", GET);
				const hook = test.use(server).onRequest("get", GET);
				if (handler === "transform") hook.transform(never);
				else hook.mockResponse(never);
				test.use(client).onResponse("get");
			});
			expect(error).toContain(`the function given to ${handler}() of step 2 onRequest("get")`);
		}

		// A factory is called by the step
		const factory = await run([probe], (test) => test.use(probe).run("send", never));
		expect(factory).toContain('It was in run "send"');

		const codec: Codec<string> = { name: "stuck", wireFormat: "text", encode: never, decode: never };
		const { server, client } = await chatPair(codec);
		const encoding = await run([server, client], (test) => {
			test.use(client).sendMessage("ping", { n: 1 });
		});
		expect(encoding).toContain('It was in sendMessage("ping")');
		expectCleanEnd(db, probe);
	});

	it("T-USE-70: a reporter that hangs delays the run by 10 s for each event that the run waits for", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const probe = new Probe("p");
		const run = scenario({ name: "s", components: [probe], timeout: 200 })
			.addReporter({ name: "stuck", onStepComplete: never })
			.run(testCase("t", (test) => test.use(probe).run("work")));

		await vi.advanceTimersByTimeAsync(10_000);
		const result = await run;

		expect(result.passed).toBe(true);
		expect(result.warnings.map(({ message }) => message)).toEqual([
			'Reporter "stuck" failed in onStepComplete(): no answer within 10000 ms. The result of the run is not affected.',
		]);
	});
});

describe("errors that nobody awaits", () => {
	it("T-USE-71: reach the process as they do without testurio", async () => {
		const events = ["uncaughtException", "unhandledRejection"];
		const emitter: EventEmitter = process;
		const kept = events.map((event) => emitter.rawListeners(event) as Array<(error: unknown) => void>);
		const seen: unknown[] = [];
		const counts: number[] = [];
		const probe = new Probe("p");
		for (const event of events) {
			emitter.removeAllListeners(event);
			emitter.on(event, (error: unknown) => seen.push(error));
		}

		try {
			const result = await scenario({ name: "s", components: [probe] }).run(
				testCase("t", (test) => {
					test.use(probe).run("work", async () => {
						counts.push(...events.map((event) => emitter.listenerCount(event)));
						setTimeout(() => {
							throw new Error("in a timer");
						});
						Promise.reject(new Error("not awaited"));
						await wait(20);
					});
				})
			);
			expect(result.passed).toBe(true);
		} finally {
			for (const [index, event] of events.entries()) {
				emitter.removeAllListeners(event);
				for (const listener of kept[index]) emitter.on(event, listener);
			}
		}

		expect(counts).toEqual([1, 1]);
		expect(seen.map(String).sort()).toEqual(["Error: in a timer", "Error: not awaited"]);
	});
});

describe("values that JSON does not know", () => {
	it("T-USE-75: do not keep a result from being reported", async () => {
		const resultsDir = await mkdtemp(path.join(import.meta.dirname, ".temp-circular-"));
		const print = vi.spyOn(console, "log").mockImplementation(() => {});
		const probe = new Probe("p");
		const db = new DataSource("db", { adapter: createFakeAdapter() });
		const circular: Record<string, unknown> = { n: 1n };
		circular.self = circular;
		const selfCaused = new Error("ring");
		selfCaused.cause = selfCaused;
		let chain = new Error("cause 100");
		for (let n = 99; n >= 1; n--) chain = new Error(`cause ${n}`, { cause: chain });
		const json = new JsonReporter();

		try {
			const result = await scenario({ name: "s", components: [db, probe] })
				.addReporter(json)
				.addReporter(new ConsoleReporter({ verbose: true }))
				.addReporter(new AllureReporter({ resultsDir }))
				.run([
					testCase("values", (test) => {
						test
							.use(db)
							.exec("read", async () => circular)
							.assert("is right", (value) => value.n === 1n);
					}),
					testCase("ring", (test) => test.use(probe).run("work", () => Promise.reject(selfCaused))),
					testCase("chain", (test) => test.use(probe).run("work", () => Promise.reject(chain))),
				]);

			expect(result.testCases.map(({ passed }) => passed)).toEqual([true, false, false]);
			expect(result.warnings).toEqual([]);
			expect(errorOf(result, "ring")).toMatch(/^ring\n {2}At: /);
			expect(errorOf(result, "chain").match(/Caused by: cause \d+/g)).toEqual(
				[2, 3, 4, 5, 6].map((n) => `Caused by: cause ${n}`)
			);
			const [values] = JSON.parse(json.getOutput()).testCases;
			expect(values.steps[0].metadata.response).toEqual({ n: "1n", self: "[Circular]" });
			expect(print).toHaveBeenCalledWith(expect.stringContaining("ring - BROKEN"));
			expect((await readdir(resultsDir)).filter((file) => file.endsWith("-result.json"))).toHaveLength(3);
		} finally {
			await rm(resultsDir, { recursive: true, force: true });
		}
	});
});
