/**
 * Events of start() for all test cases, names of connections, hooksReady, and what becomes of work that still runs when
 * its step, its test case or the run ends.
 */

import { setTimeout as sleep } from "node:timers/promises";
import { inspect } from "node:util";
import { TcpProtocol } from "@testurio/protocol-tcp";
import {
	AssertionFailedError,
	AsyncClient,
	AsyncServer,
	Client,
	HttpProtocol,
	Server,
	type TestCaseBuilder,
	TestScenario,
	testCase,
} from "testurio";
import { defineComponent, event, type ModuleContext } from "testurio/extend";
import { describe, expect, it, vi } from "vitest";
import { readable } from "../helpers/readable";
import { act } from "../helpers/run-case";

const said = event<number, string, { id: number }>("said");
const bell = event<number>("bell");
const textOf = (error: unknown) => readable(error instanceof Error ? error.message : String(error ?? ""));

function newFeed(role: "client" | "resource" = "client") {
	const sources = [{ id: 1 }, { id: 2 }];
	return defineComponent({
		kind: "Feed",
		name: "feed",
		role,
		start: ({ emit, fail, reject }) => ({
			push: (n: number, source = 0) => void emit(said, n, sources[source]).catch(fail),
			end: (source: number) => reject(new Error("the sender is gone"), { from: sources[source] }),
			refuse: () => reject(new Error("no more bells"), { event: bell }),
		}),
		steps: (make) => ({
			waitSaid: (as?: string) => make.wait(said, { as }).timeout(500),
			waitFrom: (from: string) => make.wait(said, { from }).timeout(500),
			waitBell: () => make.wait(bell).timeout(500),
			onSaid: (as?: string) => make.on(said, { as }),
			push: (n: number, source?: number) => make.action(({ state }) => state.push(n, source)),
			/** Both before anything else runs */
			pushBoth: (a: number, b: number) =>
				make.action(({ state }) => {
					state.push(a);
					state.push(b);
				}),
			/** For this test case only */
			sayHere: (n: number, source: number) =>
				make.action(async ({ emit }) => void (await emit(said, n, sources[source]))),
			end: (source: number) => make.action(({ state }) => state.end(source)),
			refuse: () => make.action(({ state }) => state.refuse()),
			find: (name: string) => make.call(name, async ({ from }) => (await from(said, name)).id),
		}),
	});
}
type Feed = ReturnType<typeof newFeed>;
const run = async (feed: Feed, ...bodies: Array<(test: TestCaseBuilder) => void>) => {
	const scenario = new TestScenario({ name: "s", timeout: 2000, components: [feed] });
	const [first, ...rest] = bodies.map((body, i) => testCase(`case ${i}`, body));
	return (await scenario.run(first, ...rest)).testCases;
};
const errorsOf = (results: Awaited<ReturnType<typeof run>>) => results.map(({ error }) => textOf(error));

describe("an event of start() for all test cases", () => {
	it.each([
		"client",
		"resource",
	] as const)("role %s: a wait of each one gets it, also after another step", async (role) => {
		const feed = newFeed(role);
		const seen: string[] = [];
		const waits = (test: TestCaseBuilder, name: string) =>
			test
				.use(feed)
				.waitSaid()
				.assert((n) => {
					seen.push(`${name} ${n}`);
					return true;
				});

		const results = await run(
			feed,
			(test) => {
				act(test, () => sleep(30));
				test.use(feed).push(1);
				waits(test, "sender");
			},
			(test) => waits(test, "at once"),
			(test) => {
				act(test, () => sleep(120));
				waits(test, "later");
			}
		);

		expect(errorsOf(results)).toEqual(["", "", ""]);
		expect(seen.sort()).toEqual(["at once 1", "later 1", "sender 1"]);
	});

	it("two waits of one test case get one message each", async () => {
		const feed = newFeed();
		const seen: number[] = [];

		const results = await run(
			feed,
			(test) => {
				act(test, () => sleep(30));
				test.use(feed).push(1);
				test.use(feed).push(2);
				act(test, () => sleep(100));
			},
			(test) => {
				for (const n of [1, 2])
					test
						.use(feed)
						.waitSaid()
						.assert((got) => seen.push(got) > 0 && got === n);
			}
		);

		expect(errorsOf(results)).toEqual(["", ""]);
		expect(seen).toEqual([1, 2]);
	});

	it("two events at once are for two waits, in each test case", async () => {
		const feed = newFeed();
		const seen: string[] = [];
		const both = (name: string) => (test: TestCaseBuilder) => {
			for (const n of [1, 2])
				test
					.use(feed)
					.waitSaid()
					.assert((got) => seen.push(`${name} ${got}`) > 0 && got === n);
		};

		const results = await run(
			feed,
			(test) => {
				act(test, () => sleep(30));
				test.use(feed).pushBoth(1, 2);
				act(test, () => sleep(50));
			},
			both("a"),
			both("b")
		);

		expect(errorsOf(results)).toEqual(["", "", ""]);
		expect(seen.sort()).toEqual(["a 1", "a 2", "b 1", "b 2"]);
	});

	it("a failed check breaks its own test case only", async () => {
		const feed = newFeed();

		const results = await run(
			feed,
			(test) => {
				act(test, () => sleep(30));
				test.use(feed).push(1);
				act(test, () => sleep(50));
			},
			(test) =>
				test
					.use(feed)
					.waitSaid()
					.assert("is 5", (n) => n === 5),
			(test) =>
				test
					.use(feed)
					.waitSaid()
					.assert("is 1", (n) => n === 1)
		);

		expect(results.map(({ status }) => status)).toEqual(["passed", "failed", "passed"]);
	});

	it("a name claims the sender: of two test cases that wait for one, each gets its own, and no other its events", async () => {
		const feed = newFeed();
		const seen: string[] = [];
		const named = (name: string) => (test: TestCaseBuilder) => {
			test
				.use(feed)
				.waitSaid("me")
				.assert((n) => seen.push(`${name} ${n}`) > 0);
			test
				.use(feed)
				.waitFrom("me")
				.assert((n) => seen.push(`${name} ${n}`) > 0);
		};

		const results = await run(
			feed,
			(test) => {
				act(test, () => sleep(30));
				test.use(feed).push(1, 0);
				test.use(feed).push(2, 1);
				act(test, () => sleep(60));
				test.use(feed).push(11, 0);
				test.use(feed).push(12, 1);
				act(test, () => sleep(60));
			},
			named("a"),
			named("b"),
			(test) => {
				test
					.use(feed)
					.onSaid()
					.assert((n) => seen.push(`all ${n}`) > 0);
				act(test, () => sleep(250));
			}
		);

		expect(errorsOf(results)).toEqual(["", "", "", ""]);
		expect(seen.sort()).toEqual(["a 1", "a 11", "all 1", "all 2", "b 12", "b 2"]);
	});
});

describe("hooksReady", () => {
	it("comes after the hooks are known and before the first action, with their names, also for init()", async () => {
		const calls: string[] = [];
		const line = event<string>("line");
		const box = defineComponent({
			kind: "Box",
			name: "box",
			testCase: { open: ({ testCase: one }) => one?.name ?? "init()" },
			steps: (make) => ({
				act: () => make.action(() => void calls.push("action")),
				onLine: (name: string) => make.on(line.of(name)).assert(() => true),
			}),
			hooksReady: async ({ own, operations }) => void calls.push(`${await own()}: ${operations.join()}`),
		});
		const scenario = new TestScenario({ name: "s", components: [box] });
		scenario.init((test) => {
			test.use(box).act();
			test.use(box).onLine("common");
		});

		await scenario.run(
			testCase("one", (test) => {
				test.use(box).act();
				test.use(box).onLine("a");
				test.use(box).onLine("b");
			})
		);

		expect(calls).toEqual(["init(): common", "action", "one: a,b", "action"]);
	});
});

describe("signal", () => {
	it("hooksReady is not called without hooks, and the reason says that the test case has ended", async () => {
		const reasons: string[] = [];
		const calls: string[] = [];
		const box = defineComponent({
			kind: "Box",
			name: "box",
			start: ({ signal }) => {
				signal.addEventListener("abort", () => reasons.push(readable(signal.reason.message)));
			},
			hooksReady: () => void calls.push("ready"),
			steps: (make) => ({
				listen: () =>
					make.action(({ signal }) => {
						signal.addEventListener("abort", () => reasons.push(readable(signal.reason.message)));
					}),
			}),
		});

		await new TestScenario({ name: "s", components: [box] }).run(testCase("one", (test) => test.use(box).listen()));

		const fix = "\n  Fix: stop this work when signal is aborted.";
		expect(reasons).toEqual([
			`Box "box": signal was aborted at the end of test case "one".${fix}`,
			`Box "box": signal was aborted at the end of the scenario.${fix}`,
		]);
		expect(calls).toEqual([]);
	});
});

describe("names", () => {
	it("one name is for one thing, as long as that has not ended", async () => {
		const feed = newFeed();

		const [result] = await run(feed, (test) => {
			test.use(feed).push(1, 0);
			test.use(feed).waitSaid("me");
			test.use(feed).push(2, 1);
			test.use(feed).waitSaid("me");
		});

		expect(result.failure?.code).toBe("ERR_WAIT_TIMEOUT");
	});
});

describe("names of senders", () => {
	it("a name is free again when its sender has ended", async () => {
		const feed = newFeed();

		const [result] = await run(feed, (test) => {
			test.use(feed).push(1, 0);
			test.use(feed).waitSaid("me");
			test.use(feed).end(0);
			test.use(feed).push(2, 1);
			test
				.use(feed)
				.waitSaid("me")
				.assert((n) => n === 2);
			test
				.use(feed)
				.find("me")
				.assert((id) => id === 2);
		});

		expect(textOf(result.error)).toBe("");
	});

	it("two hooks with a name each get one sender each", async () => {
		const feed = newFeed();
		const seen: string[] = [];

		const [result] = await run(feed, (test) => {
			for (const name of ["a", "b"])
				test
					.use(feed)
					.onSaid(name)
					.assert((n) => seen.push(`${name} ${n}`) > 0);
			test.use(feed).push(1, 0);
			test.use(feed).push(2, 1);
			act(test, () => sleep(20));
		});

		expect(textOf(result.error)).toBe("");
		expect(seen).toEqual(["a 1", "b 2"]);
	});

	it("a name that a hook of init() gives is there for every test case", async () => {
		const feed = newFeed();
		const scenario = new TestScenario({ name: "s", components: [feed] });
		scenario.init((test) => {
			test.use(feed).onSaid("common");
			test.use(feed).push(1, 1);
		});
		const finds = (test: TestCaseBuilder) => {
			test
				.use(feed)
				.find("common")
				.assert((id) => id === 2);
			test.use(feed).push(5, 0);
			test.use(feed).push(6, 1);
			test
				.use(feed)
				.waitFrom("common")
				.assert((n) => n === 6);
		};

		const { testCases } = await scenario.run([testCase("one", finds), testCase("two", finds)]);

		expect(errorsOf(testCases)).toEqual(["", ""]);
	});

	it("a wait for the next sender with the name does not end with the first one", async () => {
		const feed = newFeed();

		const [next] = await run(feed, (test) => {
			test.use(feed).push(1, 0);
			test.use(feed).waitSaid("me");
			test.use(feed).end(0);
			test.use(feed).push(2, 1);
			test.use(feed).waitSaid("me");
			test.use(feed).push(3, 1);
			test
				.use(feed)
				.waitFrom("me")
				.assert((n) => n === 3);
		});
		const other = newFeed();
		const [old] = await run(other, (test) => {
			test.use(other).push(1, 0);
			test.use(other).waitSaid("me");
			test.use(other).end(0);
			test.use(other).waitFrom("me");
			test.use(other).push(2, 1);
			test.use(other).waitSaid("me");
		});

		expect(textOf(next.error)).toBe("");
		// This one is written before the next sender, so it is for the first
		expect(textOf(old.error)).toContain("the sender is gone");

		const third = newFeed();
		const [named] = await run(third, (test) => {
			test.use(third).push(1, 0);
			test.use(third).waitSaid("me");
			test.use(third).end(0);
			test.use(third).push(2, 1);
			test.use(third).waitSaid("another");
			test.use(third).waitFrom("me");
		});
		// The next sender gets another name
		expect(textOf(named.error)).toContain("the sender is gone");
	});

	it("a sender that has ended gets no name any more", async () => {
		const feed = newFeed();

		const [result] = await run(feed, (test) => {
			test.use(feed).push(1, 0);
			test.use(feed).waitSaid("a");
			test.use(feed).end(0);
			test.use(feed).push(9, 0);
			test.use(feed).push(2, 1);
			test
				.use(feed)
				.waitSaid("b")
				.assert((n) => n === 2);
		});

		expect(textOf(result.error)).toBe("");
	});

	it("a sender belongs to the test case that named it, until that ends", async () => {
		const feed = newFeed();
		const scenario = new TestScenario({ name: "s", components: [feed] });

		const { testCases } = await scenario.run([
			testCase("one", (test) => {
				test.use(feed).push(1, 0);
				test.use(feed).waitSaid("me");
			}),
			testCase("two", (test) => {
				test.use(feed).push(5, 0);
				test
					.use(feed)
					.waitSaid()
					.assert((n) => n === 5);
			}),
		]);

		expect(errorsOf(testCases)).toEqual(["", ""]);
	});

	it("a second test case that names the sender too does not take it from the first", async () => {
		const feed = newFeed();

		const results = await run(
			feed,
			(test) => {
				test.use(feed).push(1, 0);
				test.use(feed).waitSaid("me");
				test
					.use(feed)
					.waitFrom("me")
					.assert((n) => n === 7);
			},
			(test) => {
				act(test, () => sleep(40));
				test.use(feed).sayHere(2, 0);
				test
					.use(feed)
					.waitSaid("mine")
					.assert((n) => n === 2);
				test.use(feed).push(7, 0);
				act(test, () => sleep(40));
			}
		);

		expect(errorsOf(results)).toEqual(["", ""]);
	});

	it("from() without its sender says what to do in words of the module", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true, advanceTimeDelta: 20 });
		const feed = newFeed();
		const running = new TestScenario({ name: "s", components: [feed] }).run(
			testCase("one", (test) => {
				test.use(feed).find("me");
				test.use(feed).waitSaid("me");
			})
		);
		await vi.advanceTimersByTimeAsync(5100);
		const { testCases } = await running;
		vi.useRealTimers();

		expect(testCases[0].failure?.code).toBe("ERR_NOT_CONNECTED");
		expect(textOf(testCases[0].error)).toContain('Fix: let a step before it cause the said that gets the name "me".');
		expect(textOf(testCases[0].error)).not.toMatch(/connect\(\)|autoConnect/);
	});

	it("reject() of one route leaves the waits for the others", async () => {
		const route = event<string>("route");
		const web = defineComponent({
			kind: "Web",
			name: "web",
			steps: (make) => ({
				refuse: (path: string) =>
					make.action(({ reject }) => reject(new Error(`${path} is closed`), { event: route.of(path) })),
				call: (path: string) => make.action(async ({ emit }) => void (await emit(route.of(path), "hello"))),
				waitFor: (path: string) => make.wait(route.of(path)).timeout(300),
			}),
		});
		const { testCases } = await new TestScenario({ name: "s", components: [web] }).run(
			testCase("other", (test) => {
				test.use(web).refuse("GET /a");
				test.use(web).call("GET /b");
				test.use(web).waitFor("GET /b");
			}),
			testCase("same", (test) => {
				test.use(web).refuse("GET /a");
				test.use(web).waitFor("GET /a");
			})
		);

		expect(textOf(testCases[0].error)).toBe("");
		expect(textOf(testCases[1].error)).toContain("GET /a is closed");
	});

	it("from() waits until a hook has given the name", async () => {
		const feed = newFeed();

		const results = await run(
			feed,
			(test) => {
				test.use(feed).onSaid("late");
				test
					.use(feed)
					.find("late")
					.assert((id) => id === 1);
			},
			(test) => {
				act(test, () => sleep(40));
				test.use(feed).push(1);
			}
		);

		expect(errorsOf(results)).toEqual(["", ""]);
	});

	it("from() waits no longer than its test case", async () => {
		const ends: unknown[] = [];
		const box = defineComponent({
			kind: "Box",
			name: "box",
			steps: (make) => ({
				onSaid: () => make.on(said, { as: "never" }),
				look: () => make.action(({ from }) => void from(said, "never").catch((error: unknown) => ends.push(error))),
			}),
		});

		await new TestScenario({ name: "s", components: [box] }).run(
			testCase("one", (test) => {
				test.use(box).onSaid();
				test.use(box).look();
			})
		);
		await sleep(5);

		expect(ends).toMatchObject([{ code: "ERR_TEST_CASE_ENDED" }]);
	});

	it("reject() of one event leaves the waits for another", async () => {
		const feed = newFeed();

		const [bells, sayings] = await run(
			feed,
			(test) => {
				act(test, () => sleep(30));
				test.use(feed).refuse();
				test.use(feed).waitBell();
			},
			(test) => {
				act(test, () => sleep(60));
				test.use(feed).push(1);
				test.use(feed).waitSaid();
			}
		);

		expect(textOf(bells.error)).toContain("no more bells");
		expect(textOf(sayings.error)).toBe("");
	});
});

describe("work of track() after a failure of its step", () => {
	const job = () =>
		defineComponent({
			kind: "Job",
			name: "job",
			secrets: ["pin"],
			steps: (make) => ({
				failing: (work: (signal: AbortSignal) => Promise<unknown>) =>
					make.action(async ({ track, signal }) => {
						track(work(signal));
						await sleep(20);
						throw new Error("the step is stuck");
					}),
			}),
		});
	const until = (make: (signal: AbortSignal) => unknown) => (signal: AbortSignal) =>
		new Promise((_, refuse) => {
			signal.addEventListener("abort", () => refuse(make(signal)));
		});

	it("tells code, step and error of what fails with its own error", async () => {
		const one = job();
		const scenario = new TestScenario({ name: "s", components: [one] });

		const { testCases } = await scenario.run(
			testCase("one", (test) => {
				test.use(one).failing(async () => {
					await sleep(50);
					throw new Error("refused afterwards");
				});
			})
		);

		expect(testCases[0].warnings.map(({ code, message }) => `${code} ${readable(message)}`)).toEqual([
			'WARN_MODULE_FAILED Job "job" failed in failing(): the work that it gave to track() failed after signal was aborted: refused afterwards.',
		]);
	});

	it.each<[string, (signal: AbortSignal) => unknown]>([
		["the reason", ({ reason }) => reason],
		["an error with the reason as cause", ({ reason }) => new Error("stopped", { cause: reason })],
		["an AbortError", () => new DOMException("This operation was aborted", "AbortError")],
	])("says nothing about %s", async (_, make) => {
		const one = job();
		const scenario = new TestScenario({ name: "s", components: [one] });

		const { testCases, warnings } = await scenario.run(testCase("one", (test) => test.use(one).failing(until(make))));

		expect(textOf(testCases[0].error)).toContain("the step is stuck");
		expect([...testCases[0].warnings, ...(warnings ?? [])]).toEqual([]);
	});

	it("tells the error of a step of init() once, when the step fails because of its work", async () => {
		const one = defineComponent({
			kind: "Job",
			name: "job",
			secrets: ["pin"],
			steps: (make) => ({
				send: () =>
					make.action(({ track }) =>
						track(sleep(5).then(() => Promise.reject(Object.assign(new Error("refused"), { pin: "4711" }))))
					),
			}),
		});
		const scenario = new TestScenario({ name: "s", components: [one] });
		scenario.init((test) => test.use(one).send());

		const { testCases, warnings } = await scenario.run(testCase("one", (test) => void test.use(one)));

		expect(textOf(testCases[0].error)).toContain("refused");
		expect(warnings ?? []).toEqual([]);
	});

	it("an error that fail() gets after the end of the test case is WARN_LATE_ERROR", async () => {
		const one = defineComponent({
			kind: "Job",
			name: "job",
			steps: (make) => ({
				late: () => make.action(({ fail }) => void setTimeout(() => fail(new Error("too late")), 40)),
				pause: () => make.action(() => sleep(120)),
			}),
		});
		const scenario = new TestScenario({ name: "s", components: [one] });

		const { testCases, warnings } = await scenario.run([
			testCase("one", (test) => test.use(one).late()),
			testCase("two", (test) => test.use(one).pause()),
		]);

		expect(testCases.map(({ status }) => status)).toEqual(["passed", "passed"]);
		expect((warnings ?? []).map(({ code }) => code)).toEqual(["WARN_LATE_ERROR"]);
		expect((warnings ?? [])[0].message).toContain('after the end of test case "one"');
	});

	it("tells it for a step of init() too, as a warning of the run", async () => {
		const one = job();
		const scenario = new TestScenario({ name: "s", components: [one] });
		scenario.init((test) =>
			test.use(one).failing(async () => {
				await sleep(5);
				throw new Error("refused before");
			})
		);

		const { testCases, warnings } = await scenario.run(testCase("one", (test) => void test.use(one)));

		expect(textOf(testCases[0].error)).toContain("the step is stuck");
		expect((warnings ?? []).map(({ message }) => message).join()).toContain("refused before");
	});
});

interface Chat {
	clientMessages: { hello: { n: number } };
	serverMessages: { news: { text: string } };
}

describe("cancel() while work still runs", () => {
	const cancelled = async (
		components: ConstructorParameters<typeof TestScenario>[0]["components"],
		body: (test: TestCaseBuilder) => void,
		init?: (test: TestCaseBuilder) => void
	) => {
		const scenario = new TestScenario({ name: "s", components });
		if (init) scenario.init(init);
		const session = scenario.session();
		await session.start();
		const running = session.runTestCase(testCase("one", body));
		await sleep(200);
		const cancelledAt = performance.now();
		session.cancel();
		const result = await running;
		const ms = performance.now() - cancelledAt;
		await session.stop();
		return { status: result.status, code: result.failure?.code, error: textOf(result.error), ms };
	};
	const job = () =>
		defineComponent({
			kind: "Job",
			name: "job",
			steps: (make) => ({
				send: (ms = 5000) => make.action(({ track, signal }) => track(sleep(ms, undefined, { signal }))),
				/** Work that does not end with the signal, and says nothing */
				swallow: () => make.action(({ track }) => track(sleep(700))),
				ink: () => make.action(({ warn }) => warn("job/INK", "low on ink")),
				grumble: () =>
					make.action(({ track, signal }) =>
						track(
							sleep(5000, undefined, { signal }).catch(() => {
								throw new Error("the paper is stuck");
							})
						)
					),
				say: () => make.action(({ emit, fail }) => void emit(said, 1, { id: 1 }).catch(fail)),
				onSaid: () => make.on(said),
			}),
		});
	/** A handler of a native component that runs longer than the test */
	function native(delay: number) {
		const protocol = () => new TcpProtocol<Chat>();
		const server = new AsyncServer("chat", { protocol: protocol(), listenAddress: { host: "127.0.0.1", port: 0 } });
		const ann = new AsyncClient("ann", {
			protocol: protocol(),
			targetAddress: () => server.address ?? { host: "127.0.0.1", port: 0 },
		});
		const body = (test: TestCaseBuilder) => {
			test.use(server).onMessage("hello").delay(delay);
			test.use(ann).connect();
			test.use(ann).sendMessage("hello", { n: 1 });
			act(test, () => sleep(50));
		};
		return { components: [server, ann], body };
	}

	it("work of track() ends as broken at once, and the text says that the run was cancelled", async () => {
		const one = job();

		const { status, error, ms } = await cancelled([one], (test) => test.use(one).send());

		expect(status).toBe("broken");
		expect(error).toContain("cancelled");
		expect(ms).toBeLessThan(500);
	});

	it.each([
		"test case",
		"init()",
	])("the same for a function of the test in a hook of a module, declared in the %s", async (place) => {
		const one = job();
		const slow = (test: TestCaseBuilder) =>
			void test
				.use(one)
				.onSaid()
				.assert(async () => {
					await sleep(700);
					return true;
				});

		const { status, error, ms } = await cancelled(
			[one],
			(test) => {
				if (place === "test case") slow(test);
				test.use(one).say();
				act(test, () => sleep(20));
			},
			place === "init()" ? slow : undefined
		);

		expect(status).toBe("broken");
		expect(error).toContain("cancelled");
		expect(ms).toBeLessThan(500);
	});

	it("the same for a handler of a native component, also beside work of a module", async () => {
		const one = job();
		const [alone, beside] = [native(5000), native(5000)];

		const first = await cancelled(alone.components, alone.body);
		const second = await cancelled([...beside.components, one], (test) => {
			beside.body(test);
			test.use(one).send(20);
		});

		for (const { status, error, ms } of [first, second]) {
			expect(status).toBe("broken");
			expect(error).toMatch(/^The run was cancelled\./);
			expect(ms).toBeLessThan(500);
		}
	});

	it("a test case whose work has ended before the cancel has its own result", async () => {
		const { components, body } = native(20);

		const { status, error } = await cancelled(components, body);

		expect(status).toBe("passed");
		expect(error).toBe("");
	});

	interface Shop {
		get: { request: { method: "GET"; path: string }; response: { code: 200; body: { n: number } } };
	}
	/** A server that answers after 5 seconds, and a client that has asked */
	function slowShop() {
		const protocol = () => new HttpProtocol<Shop>();
		const server = new Server("shop", { protocol: protocol(), listenAddress: { host: "127.0.0.1", port: 0 } });
		const client = new Client("api", {
			protocol: protocol(),
			targetAddress: () => server.address ?? { host: "127.0.0.1", port: 0 },
		});
		const request = { method: "GET", path: "/slow" } as const;
		const body = (test: TestCaseBuilder) => {
			test
				.use(server)
				.onRequest("get", request)
				.delay(5000)
				.mockResponse(() => ({ code: 200, body: { n: 1 } }));
			test.use(client).request("get", request);
			act(test, () => sleep(50));
		};
		return { components: [server, client], body };
	}

	it.each([
		["a handler of AsyncServer", () => native(5000)],
		["an HTTP mock", slowShop],
		[
			"work of track()",
			() => {
				const one = job();
				return { components: [one], body: (test: TestCaseBuilder) => test.use(one).send() };
			},
		],
		["a step", () => ({ components: [], body: (test: TestCaseBuilder) => act(test, () => sleep(5000)) })],
	])("a hook that has failed before stays the failure, while %s still runs", async (_, slow) => {
		const failing = defineComponent({
			kind: "Feed",
			name: "other",
			steps: (make) => ({
				say: () => make.action(({ emit, fail }) => void emit(said, 1, { id: 1 }).catch(fail)),
				onSaid: () => make.on(said),
			}),
		});
		const { components, body } = slow();

		const { status, code, error, ms } = await cancelled([...components, failing], (test) => {
			test
				.use(failing)
				.onSaid()
				.assert("is two", (n) => n === 2);
			test.use(failing).say();
			act(test, () => sleep(20));
			body(test);
		});

		expect(status).toBe("failed");
		expect(code).toBe("ERR_ASSERTION");
		expect(error).toMatch(/^Assertion failed: is two/);
		expect(ms).toBeLessThan(500);
	});

	it.each([
		[
			"that a step gave before the cancel",
			"failed",
			"job/INK",
			(test: TestCaseBuilder, one: ReturnType<typeof job>) => test.use(one).ink(),
		],
		// The work that the cancel has cut could still have called it
		[
			"of a hook that nobody has called yet",
			"broken",
			undefined,
			(test: TestCaseBuilder, one: ReturnType<typeof job>) => void test.use(one).onSaid(),
		],
		[
			"that comes with the cancel",
			"broken",
			undefined,
			(test: TestCaseBuilder, one: ReturnType<typeof job>) => test.use(one).grumble(),
		],
	])("with failOnWarnings a warning %s: %s", async (_, status, code, warn) => {
		const one = job();
		const scenario = new TestScenario({ name: "s", components: [one], failOnWarnings: true });
		const session = scenario.session();
		await session.start();
		const running = session.runTestCase(
			testCase("one", (test) => {
				warn(test, one);
				test.use(one).swallow();
			})
		);
		await sleep(100);
		session.cancel();
		const result = await running;
		await session.stop();

		expect(result.status).toBe(status);
		expect(result.failure?.code).toBe(code);
		expect(result.warnings.map(({ code }) => code)).not.toContain("WARN_UNUSED_HOOK");
		if (status === "broken") expect(textOf(result.error)).toMatch(/^The run was cancelled\./);
		else expect(textOf(result.error)).toBe('Job "job": low on ink');
	});

	it.each([
		["a warning of stepsEnded() before the cancel counts", "failed", 0, 200],
		["one that comes after the cancel does not", "broken", 200, 0],
	])("failOnWarnings, a cancel after the steps: %s", async (_, status, before, whileClosing) => {
		const till = defineComponent({
			kind: "Till",
			name: "till",
			testCase: { open: () => 1, close: () => sleep(whileClosing) },
			stepsEnded: async () => {
				await sleep(before);
				throw new Error("a receipt is left");
			},
			steps: (make) => ({ open: () => make.action(async ({ own }) => void (await own())) }),
		});
		const session = new TestScenario({ name: "s", components: [till], failOnWarnings: true }).session();
		await session.start();
		const running = session.runTestCase(testCase("one", (test) => test.use(till).open()));
		await sleep(100);
		session.cancel();
		const result = await running;
		await session.stop();

		expect(result.status).toBe(status);
		expect(result.warnings.map(({ message }) => message).join()).toContain("a receipt is left");
		if (status === "failed") expect(textOf(result.error)).toContain("a receipt is left");
		else expect(textOf(result.error)).toMatch(/^The run was cancelled\./);
	});

	it("a step that has failed by itself comes before the check of a hook", async () => {
		const one = job();
		const { status, error } = await cancelled([one], (test) => {
			test
				.use(one)
				.onSaid()
				.assert("is two", (n) => n === 2);
			test.use(one).say();
			act(test, () => {
				throw new Error("no ink");
			});
			test.use(one).send();
		});

		expect(status).toBe("broken");
		expect(error).toMatch(/^no ink/);
		expect(error).toContain("Assertion failed: is two");
	});

	it("an error of a hook that is no check comes after the step that the cancel has ended", async () => {
		const one = job();
		const { status, error } = await cancelled([one], (test) => {
			test
				.use(one)
				.onSaid()
				.assert(() => {
					throw new TypeError("the hook is wrong");
				});
			test.use(one).say();
			act(test, () => sleep(5000));
		});

		expect(status).toBe("broken");
		expect(error).toMatch(/^The run was cancelled\./);
		expect(error).toContain("the hook is wrong");
	});

	it("the text for an HTTP mock names the handler that still ran", async () => {
		const { components, body } = slowShop();

		const { status, error } = await cancelled(components, body);

		expect(status).toBe("broken");
		expect(error).toMatch(
			/^The run was cancelled\.\n {2}Thrown by: mockResponse of onRequest\("get"\) of Server "shop"/
		);
	});

	it("after() still waits for its own work", async () => {
		const one = job();
		const log: string[] = [];
		const session = new TestScenario({ name: "s", components: [one] }).session();
		await session.start();
		const slow = testCase("one", (test) => act(test, () => sleep(400))).after((test) => {
			test
				.use(one)
				.onSaid()
				.assert(async () => {
					await sleep(100);
					log.push("handled");
					return true;
				});
			test.use(one).say();
		});

		const running = session.runTestCase(slow);
		await sleep(50);
		session.cancel();
		const result = await running;
		log.push("result");
		await session.stop();

		expect(result.status).toBe("broken");
		expect(log).toEqual(["handled", "result"]);
	});

	it("after() and stop() still run, and a failure of the test case stays the first", async () => {
		const log: string[] = [];
		const { components, body } = native(5000);
		const scenario = new TestScenario({ name: "s", components });
		scenario.stop((test) => act(test, () => log.push("stop")));
		const session = scenario.session();
		await session.start();
		const failing = testCase("one", (test) => {
			body(test);
			act(test, () => {
				throw new Error("no ink");
			});
		}).after((test) => act(test, () => log.push("after")));

		const running = session.runTestCase(failing);
		await sleep(200);
		session.cancel();
		const result = await running;
		await session.stop();

		expect(log).toEqual(["after", "stop"]);
		expect(textOf(result.error)).toMatch(/^no ink/);
	});
});

describe("work that ends when the result is known", () => {
	it("an own error that comes later than the result is a warning of the run", async () => {
		const one = defineComponent({
			kind: "Job",
			name: "job",
			steps: (make) => ({
				send: () =>
					make.action(({ track, signal }) =>
						track(
							new Promise((_, refuse) => {
								signal.addEventListener("abort", () => setTimeout(() => refuse(new Error("the disk is full")), 50));
							})
						)
					),
				late: () =>
					make.action(({ track }) => {
						setTimeout(() => track(Promise.reject(new Error("begun too late"))), 40);
					}),
				pause: () => make.action(() => sleep(150)),
			}),
		});
		const scenario = new TestScenario({ name: "s", components: [one] });

		const { testCases, warnings } = await scenario.run([
			testCase("slow", (test) => test.use(one).send()),
			testCase("late", (test) => test.use(one).late()),
			testCase("last", (test) => test.use(one).pause()),
		]);

		expect(testCases.map(({ status }) => status)).toEqual(["passed", "passed", "passed"]);
		expect((warnings ?? []).map(({ code }) => code).sort()).toEqual(["WARN_LATE_ERROR", "WARN_MODULE_FAILED"]);
		const texts = (warnings ?? []).map(({ message }) => message).join("\n");
		expect(texts).toContain("the disk is full");
		expect(texts).toContain("begun too late");
	});
});

describe("what comes when nobody can put it in a result", () => {
	const newBox = () =>
		defineComponent({
			kind: "Box",
			name: "box",
			steps: (make) => ({
				late: (ms: number) =>
					make.action(({ fail, warn }) => {
						setTimeout(() => {
							fail(new Error("the lid fell off"));
							warn("box/SLOW", "the lid was slow");
						}, ms);
					}),
			}),
		});

	it("a component of one test case tells it in the result of the run, with the name of the test case", async () => {
		const [box, feed] = [newBox(), newFeed()];
		const scenario = new TestScenario({ name: "s", components: [feed] });

		const { testCases, warnings = [] } = await scenario.run([
			testCase("one", (test) => test.use(box).late(40)),
			testCase("two", (test) => act(test, () => sleep(150))),
		]);

		expect(errorsOf(testCases)).toEqual(["", ""]);
		expect(warnings.map(({ code, message }) => `${code} ${readable(message)}`).sort()).toEqual([
			'WARN_LATE_ERROR Box "box" had an error after the end of test case "one", no test case shows it: the lid fell off',
			'box/SLOW Box "box": the lid was slow (after the end of test case "one")',
		]);
	});

	it("an error that fail() gets while the part of a test case closes is one of that test case", async () => {
		const box = defineComponent({
			kind: "Box",
			name: "box",
			testCase: {
				open: ({ fail }) => ({ close: () => fail(new Error("the lid did not close")) }),
				close: (own) => own.close(),
			},
			steps: (make) => ({ use: () => make.action(async ({ own }) => void (await own())) }),
		});

		const { testCases, warnings = [] } = await new TestScenario({ name: "s", components: [box] }).run([
			testCase("one", (test) => test.use(box).use()),
			testCase("two", (test) => act(test, () => {})),
		]);

		expect(testCases.map(({ status }) => status)).toEqual(["broken", "passed"]);
		expect(textOf(testCases[0].error)).toContain("the lid did not close");
		expect(warnings).toEqual([]);
	});

	it("T-21: with `secret: true` the warning for a check that fails after the end does not show its text", async () => {
		const job = defineComponent({
			kind: "Job",
			name: "job",
			steps: (make) => ({
				send: () =>
					make.action(
						"send",
						({ track, signal }) => {
							const stopped = new Promise((_resolve, reject) => {
								signal.addEventListener("abort", () => {
									setTimeout(() => reject(new AssertionFailedError("Expected 4711")), 30);
								});
							});
							track(stopped);
						},
						{ secret: true }
					),
			}),
		});

		const { testCases, warnings = [] } = await new TestScenario({ name: "s", components: [job] }).run([
			testCase("one", (test) => test.use(job).send()),
			testCase("two", (test) => act(test, () => sleep(100))),
		]);

		expect(errorsOf(testCases)).toEqual(["", ""]);
		expect(warnings).toHaveLength(1);
		expect(warnings[0].message).toContain('after the end of test case "one"');
		expect(inspect({ testCases, warnings }, { depth: null })).not.toContain("4711");
	});

	it("work of a component of one test case that does not end is a warning of that test case, told once", async () => {
		const one = defineComponent({
			kind: "Job",
			name: "job",
			steps: (make) => ({ send: () => make.action(({ track }) => track(new Promise(() => {}))) }),
		});

		const { testCases, warnings = [] } = await new TestScenario({ name: "s" }).run(
			testCase("one", (test) => test.use(one).send())
		);

		expect(testCases[0].status).toBe("passed");
		expect(testCases[0].warnings.map(({ message }) => readable(message))).toEqual([
			'Job "job" failed in send(): the work that it gave to track() did not end with the test case.',
		]);
		expect(warnings).toEqual([]);
	});

	it("an error that a step of stop() gives to fail() is told once", async () => {
		const box = defineComponent({
			kind: "Box",
			name: "box",
			steps: (make) => ({ close: () => make.action(({ fail }) => fail(new Error("the lid is open"))) }),
		});
		const scenario = new TestScenario({ name: "s", components: [box] });
		scenario.stop((test) => test.use(box).close());

		const result = await scenario.run(testCase("one", (test) => act(test, () => {})));

		expect(result.passed).toBe(false);
		expect(textOf(result.error)).toContain("the lid is open");
		expect(result.warnings ?? []).toEqual([]);
	});

	it("after the end of the run it is a warning of Node", async () => {
		const box = newBox();
		const told: string[] = [];
		const listen = (warning: Error) => told.push(readable(warning.message));
		process.on("warning", listen);

		const { warnings = [] } = await new TestScenario({ name: "s", components: [box] }).run(
			testCase("one", (test) => test.use(box).late(60))
		);
		expect(warnings).toEqual([]);
		await sleep(100);
		process.off("warning", listen);

		expect(told).toEqual([
			'Box "box" had an error after the end of test case "one", no test case shows it: the lid fell off',
			'Box "box": the lid was slow (after the end of test case "one")',
		]);
	});

	it("work of a step of init() that is too slow is ended at once, not with the scenario", async () => {
		let isEnded = false;
		const seen: boolean[] = [];
		const one = defineComponent({
			kind: "Job",
			name: "job",
			steps: (make) => ({
				send: () =>
					make.action(({ track, signal }) => {
						signal.addEventListener("abort", () => {
							isEnded = true;
						});
						track(new Promise(() => {}));
					}),
				look: () => make.action(() => void seen.push(isEnded)),
			}),
		});
		const scenario = new TestScenario({ name: "s", components: [one] });
		scenario.init((test) => test.use(one).send());

		await scenario.run(testCase("one", (test) => test.use(one).look()));

		expect(seen).toEqual([true]);
	});
});

describe("work of start()", () => {
	it("is no failure when it ends because the component stops", async () => {
		let whole: ModuleContext | undefined;
		const one = defineComponent({
			kind: "Job",
			name: "job",
			start: (context) => {
				whole = context;
				context.track(sleep(5000, undefined, { signal: context.signal }));
			},
			steps: (make) => ({ pause: () => make.action(() => sleep(10)) }),
		});

		const result = await new TestScenario({ name: "s", components: [one] }).run(
			testCase("one", (t) => t.use(one).pause())
		);

		expect(result.passed).toBe(true);
		expect(result.warnings ?? []).toEqual([]);
		expect(whole?.signal.aborted).toBe(true);
	});
});
