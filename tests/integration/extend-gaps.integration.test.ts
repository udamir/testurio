/**
 * What `fail()` of a component of testurio/extend ends, where a hook has failed, routes of one name, shared
 * adapters, and a broken stream of a rebuilt Server.
 */

import { setTimeout as sleep } from "node:timers/promises";
import {
	HttpProtocol,
	Server,
	stopKept,
	type TestCaseBuilder,
	type TestCaseResult,
	TestScenario,
	testCase,
} from "testurio";
import { defineComponent, event, type ModuleContext, moduleError } from "testurio/extend";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { act } from "../helpers/run-case";
import { kitServer } from "../kit/server";

const count = (text = "", part = "") => text.split(part).length - 1;
const AT = "tests\\/integration\\/extend-gaps\\.integration\\.test\\.ts:\\d+:\\d+";
const ENDED = "the process has ended";

const line = event<string, string>("line");

/** `whole` gets the context of start() of each box, which belongs to no test case */
function boxes() {
	const whole = new Map<string, ModuleContext>();
	const ended = () => moduleError("box/ENDED", ENDED);
	const make_ = (name: string) =>
		defineComponent({
			kind: "Box",
			name,
			start: (context) => {
				whole.set(name, context);
			},
			steps: (make) => ({
				fail: (ms: number) =>
					make.action(({ fail }) => {
						setTimeout(() => fail(ended()), ms);
					}),
				failAll: (ms: number) =>
					make.action(() => {
						setTimeout(() => whole.get(name)?.fail(ended()), ms);
					}),
				say: (what: string) =>
					make.action(what, ({ emit, fail }) => {
						emit(line, what).catch(fail);
					}),
				onLine: (what: string) =>
					make.on(line, {
						matcher: (one) => one === what,
						label: what,
						methods: ({ answer }) => ({ reply: answer }),
					}),
				waitLine: (what: string) => make.wait(line, { matcher: (one) => one === what, label: what }),
				wait: (ms: number) => make.action(String(ms), () => sleep(ms)),
			}),
		});
	const box = make_("box");
	const other = make_("other");
	const run = (...cases: Array<(test: TestCaseBuilder) => void>) =>
		new TestScenario({ name: "s", components: [box, other] }).run(
			...cases.map((steps, index) => testCase(`case ${index}`, steps))
		);
	return { box, other, run };
}

describe("T-30: fail() ends the waits (D-39)", () => {
	it("T-30: a wait that runs ends at once with the error, which is told once", async () => {
		const { box, run } = boxes();

		const { testCases } = await run((test) => {
			test.use(box).fail(20);
			test.use(box).waitLine("ready").timeout(10_000);
		});

		const [result] = testCases;
		expect(result.status).toBe("broken");
		expect(result.failure?.code).toBe("box/ENDED");
		expect(result.duration).toBeLessThan(2000);
		expect(count(result.error, ENDED)).toBe(1);
		expect(result.error).toContain('step 2/2 waitLine("ready"), Box "box"');
	});

	it("T-30: a wait that begins later ends at once", async () => {
		const { box, run } = boxes();

		const { testCases } = await run((test) => {
			test.use(box).fail(1);
			test.use(box).wait(40);
			test.use(box).waitLine("ready").timeout(10_000);
		});

		expect(testCases[0].failure?.code).toBe("box/ENDED");
		expect(testCases[0].duration).toBeLessThan(2000);
	});

	it("T-30: the waits of another test case go on", async () => {
		const { box, run } = boxes();

		const { testCases } = await run(
			(test) => {
				test.use(box).fail(20);
				test.use(box).waitLine("ready").timeout(10_000);
			},
			(test) => {
				test.use(box).wait(60);
				test.use(box).say("ready");
				test.use(box).waitLine("ready").timeout(2000);
			}
		);

		expect(testCases.map(({ status }) => status)).toEqual(["broken", "passed"]);
	});

	it("T-30: the waits of another component go on", async () => {
		const { box, other, run } = boxes();

		const { testCases } = await run((test) => {
			test.use(box).fail(10);
			test.use(other).waitLine("x").timeout(80);
		});

		expect(testCases[0].error).toContain("Timeout after 80ms");
		expect(testCases[0].error).toContain(ENDED);
	});

	it("T-30: a wait that has its message goes on", async () => {
		const { box, run } = boxes();

		const { testCases } = await run((test) => {
			test.use(box).say("ready");
			test.use(box).fail(10);
			test
				.use(box)
				.waitLine("ready")
				.delay(40)
				.assert("late, but it came", () => true);
		});

		expect(testCases[0].failure?.code).toBe("box/ENDED");
		expect(testCases[0].steps.map(({ status }) => status)).toEqual(["passed", "passed", "passed"]);
	});

	it("T-30: a wait of after() ends at once too", async () => {
		const { box } = boxes();
		const scenario = new TestScenario({ name: "s", components: [box] });

		const { testCases } = await scenario.run(
			testCase("one", (test) => {
				test.use(box).fail(1);
				test.use(box).wait(20);
			}).after((test) => {
				test.use(box).waitLine("ready").timeout(10_000);
			})
		);

		const [result] = testCases;
		expect(result.failure?.code).toBe("box/ENDED");
		expect(result.duration).toBeLessThan(2000);
		expect(result.steps.map(({ status }) => status)).toEqual(["passed", "passed", "broken"]);
	});

	it("T-30: that of start() ends the waits of each test case that runs", async () => {
		const { box, run } = boxes();

		const { testCases } = await run(
			(test) => {
				test.use(box).waitLine("a").timeout(10_000);
			},
			(test) => {
				test.use(box).failAll(20);
				test.use(box).waitLine("b").timeout(10_000);
			}
		);

		expect(testCases.map(({ failure }) => failure?.code)).toEqual(["box/ENDED", "box/ENDED"]);
		for (const result of testCases) expect(result.duration).toBeLessThan(2000);
	});

	it("T-30: a failure that the test knows ends no wait", async () => {
		const { box, run } = boxes();

		const { testCases } = await run((test) => {
			test
				.use(box)
				.onLine("a")
				.reply(() => {
					throw new Error("mine");
				});
			test.use(box).say("a");
			test.use(box).wait(20);
			test.use(box).say("b");
			test.use(box).waitLine("b").timeout(2000);
		});

		expect(testCases[0].steps.map(({ status }) => status)).not.toContain("broken");
		expect(testCases[0].steps.map(({ status }) => status)).not.toContain("skipped");
		expect(count(testCases[0].error, "mine")).toBe(1);
	});
});

describe("T-30: one error object for several test cases and scenarios (D-39)", () => {
	const GONE = "the service is gone";

	function box(lifetime: "scenario" | "file") {
		const gone = new Error(GONE);
		let whole: ModuleContext | undefined;
		const component = defineComponent({
			kind: "Box",
			name: "box",
			lifetime,
			start: (context) => {
				whole = context;
			},
			steps: (make) => ({
				ends: () =>
					make.action(({ fail }) => {
						fail(gone);
						fail(gone);
					}),
				endsAll: () =>
					make.action(() => {
						whole?.fail(gone);
					}),
				throws: () =>
					make.action(() => {
						throw gone;
					}),
				idle: () => make.action(() => sleep(20)),
			}),
		});
		return { component, gone };
	}

	afterAll(() => stopKept());

	it.each([
		"scenario",
		"file",
	] as const)("T-30: given to fail() it breaks each one once, with its own place, lifetime %s", async (lifetime) => {
		const { component } = box(lifetime);
		const ends = (name: string) =>
			testCase(name, (test) => {
				test.use(component).ends();
				test.use(component).idle();
			});
		const endsAll = (name: string) =>
			testCase(name, (test) => {
				test.use(component).endsAll();
				test.use(component).idle();
			});
		const scenario = () => new TestScenario({ name: "s", components: [component] });

		const results = [
			await scenario().run([ends("a"), ends("b")]),
			await scenario().run(ends("c"), ends("d")),
			await scenario().run(endsAll("e")),
			await scenario().run(endsAll("f")),
		].flatMap(({ testCases }) => testCases);

		expect(results.map(({ name }) => name)).toEqual(["a", "b", "c", "d", "e", "f"]);
		for (const { name, status, error = "" } of results) {
			expect(status, name).toBe("broken");
			expect(count(error, GONE), name).toBe(1);
			// A place, where one is told, is that of this test case
			expect(count(error, 'test case "'), name).toBe(count(error, `test case "${name}"`));
		}
	});

	it("T-30: thrown by steps it is the object in the first test case, and a copy in the others", async () => {
		const { component, gone } = box("scenario");
		const throws = (name: string) => testCase(name, (test) => test.use(component).throws());

		const { testCases } = await new TestScenario({ name: "s", components: [component] }).run([
			throws("g"),
			throws("h"),
		]);

		const [first, second] = testCases;
		expect(first.failure?.error).toBe(gone);
		expect(second.failure?.error).not.toBe(gone);
		expect(second.failure?.error).toBeInstanceOf(Error);
		for (const { name, error } of testCases) {
			expect(error).toContain(`At: test case "${name}"`);
			expect(count(error, GONE)).toBe(1);
		}
	});
});

describe("T-30: where a hook has failed (D-43)", () => {
	const mail = event<string>("mail");
	const inbox = defineComponent({
		kind: "Inbox",
		name: "inbox",
		steps: (make) => ({
			take: (to: string) =>
				make.action(to, async ({ emit }) => {
					await emit(mail, to).catch(() => {});
				}),
			onMail: (to: string) => make.on(mail, { label: to }),
			wait: (ms: number) => make.action(String(ms), () => sleep(ms)),
		}),
	});
	const HOOK = 'onMail\\("ann"\\), Inbox "inbox", ';
	const run = async (scenario: TestScenario, body: (test: TestCaseBuilder) => void): Promise<TestCaseResult> =>
		(await scenario.run(testCase("one", body))).testCases[0];
	const plain = () => new TestScenario({ name: "s", components: [inbox] });

	it("T-30: a check of a hook names the component, the hook, the step and the line", async () => {
		const result = await run(plain(), (test) => {
			test
				.use(inbox)
				.onMail("ann")
				.assert("is for bob", (to) => to === "bob");
			test.use(inbox).take("ann");
		});

		expect(result.failure?.code).toBe("ERR_ASSERTION");
		// R-03: the number of the hook
		expect(result.failure?.step).toBe(1);
		expect(result.error).toMatch(new RegExp(`At: test case "one", step 1/2 ${HOOK}${AT}`));
	});

	it("T-30: validate() of a hook too", async () => {
		const result = await run(plain(), (test) => {
			test
				.use(inbox)
				.onMail("ann")
				.validate({
					parse: (): string => {
						throw new Error("too short");
					},
				});
			test.use(inbox).take("ann");
		});

		expect(result.failure?.code).toBe("ERR_VALIDATION");
		expect(result.error).toMatch(new RegExp(`At: test case "one", step 1/2 ${HOOK}${AT}`));
	});

	it("T-30: a hook of init() that fails in a test case has no step number", async () => {
		const scenario = plain().init((test) => {
			test
				.use(inbox)
				.onMail("ann")
				.assert("of init()", () => false);
		});

		const result = await run(scenario, (test) => {
			test.use(inbox).take("ann");
		});

		expect(result.failure?.code).toBe("ERR_ASSERTION");
		expect(result.failure?.step).toBeUndefined();
		expect(result.error).toMatch(new RegExp(`At: test case "one", ${HOOK}${AT}`));
	});

	it("T-30: a hook that fails while init() runs names its step", async () => {
		const scenario = plain().init((test) => {
			test
				.use(inbox)
				.onMail("ann")
				.assert("in init()", () => false);
			test.use(inbox).take("ann");
			test.use(inbox).wait(20);
		});

		const result = await run(scenario, () => {});

		expect(result.failure?.code).toBe("ERR_INIT_FAILED");
		expect(result.error).toMatch(new RegExp(`At: step 1/3 ${HOOK}${AT}`));
	});
});

describe("T-30: routes of one name", () => {
	const get = event<string, string, { path: string }>("get");

	/**
	 * Two test cases at once, each with a hook for its path. The requests come from outside, through start(), when
	 * both hooks are there. `asked`: the paths that the test cases ask for
	 */
	async function run(paths: string[], asked: Array<string | undefined>) {
		let outside: ModuleContext | undefined;
		const answers: unknown[] = [];
		const web = defineComponent({
			kind: "Web",
			name: "web",
			role: "server",
			start: (context) => {
				outside = context;
			},
			steps: (make) => ({
				onGet: (path: string) =>
					make.on(
						get.of("get", (from) => from.path === path),
						{ methods: ({ answer }) => ({ reply: answer }) }
					),
				ask: (path: string) =>
					make.action(path, async () => {
						const told = await outside?.emit(get.of("get"), path, { path }).catch(() => undefined);
						answers.push(told?.kind === "answer" ? told.answer : undefined);
					}),
				wait: (ms: number) => make.action(String(ms), () => sleep(ms)),
			}),
		});
		const { testCases } = await new TestScenario({ name: "s", components: [web] }).run(
			...paths.map((path, index) =>
				testCase(`case ${index}`, (test) => {
					test
						.use(web)
						.onGet(path)
						.reply(() => `of ${path}`);
					test.use(web).wait(20);
					const wanted = asked[index];
					if (wanted) test.use(web).ask(wanted);
					test.use(web).wait(40);
				})
			)
		);
		return { testCases, answers };
	}

	it("T-30: two test cases may answer different routes", async () => {
		const { testCases, answers } = await run(["/1", "/2"], ["/1", "/2"]);

		expect(testCases.map(({ error }) => error)).toEqual([undefined, undefined]);
		expect(testCases.flatMap(({ warnings }) => warnings)).toEqual([]);
		expect(answers.map(String).sort()).toEqual(["of /1", "of /2"]);
	});

	it("T-30: the same route is refused when the message comes", async () => {
		const { testCases } = await run(["/1", "/1"], ["/1", undefined]);

		expect(testCases.map(({ failure }) => failure?.code)).toEqual(["ERR_OVERLAPPING_MOCK", "ERR_OVERLAPPING_MOCK"]);
	});
});

describe("T-30: resources (D-41)", () => {
	function scene() {
		const log: string[] = [];
		const adapter = (name: string, more: { init?: () => void } = {}) => ({
			...more,
			dispose: async () => {
				log.push(`dispose ${name}`);
			},
		});
		const user = (name: string, resources: readonly object[], lifetime?: "scenario" | "file") =>
			defineComponent({
				kind: "User",
				name,
				resources,
				lifetime,
				stop: () => {
					log.push(`stop ${name}`);
				},
				steps: (make) => ({ go: (ms: number) => make.action(() => sleep(ms)) }),
			});
		const run = (components: Array<ReturnType<typeof user>>, ms = 0) =>
			new TestScenario({ name: "s", components }).run(
				testCase("one", (test) => {
					for (const component of components) test.use(component).go(ms);
				})
			);
		return { log, adapter, user, run };
	}

	it("T-30: one that two components share is closed once, after both. One with init() is not closed", async () => {
		const { log, adapter, user, run } = scene();
		const shared = adapter("broker");

		const result = await run([user("a", [shared]), user("b", [shared, adapter("own", { init: () => {} })])]);

		expect(result.passed).toBe(true);
		expect(log.slice(0, 2).sort()).toEqual(["stop a", "stop b"]);
		expect(log.slice(2)).toEqual(["dispose broker"]);
	});

	it("T-30: components with two lifetimes cannot share one", async () => {
		const { adapter, user, run } = scene();
		const shared = adapter("broker");

		const result = await run([user("c", [shared]), user("d", [shared], "file")]);

		expect(result.testCases[0].failure?.code).toBe("ERR_INVALID_OPTION");
	});

	it("T-30: nor two scenarios that run at once", async () => {
		const { adapter, user, run } = scene();
		const shared = adapter("broker");

		const results = await Promise.all([run([user("e", [shared])], 30), run([user("f", [shared])], 30)]);

		expect(results.map(({ passed }) => passed).sort()).toEqual([false, true]);
		expect(results.find(({ passed }) => !passed)?.testCases[0].failure?.code).toBe("ERR_COMPONENT_IN_USE");
	});

	it("T-30: an error of dispose() is told with the component", async () => {
		const { user, run } = scene();
		const busy = {
			dispose: () => {
				throw new Error("still busy");
			},
		};

		const result = await run([user("g", [busy])]);

		expect(result.passed).toBe(false);
		expect(result.error).toMatch(/User "g"[\s\S]*still busy/);
	});
});

describe("T-30: resources of a kept component (D-41)", () => {
	afterEach(() => stopKept());

	function scene(lifetime: "file" | "run") {
		const log: string[] = [];
		const pool = {
			dispose: async () => {
				log.push("dispose");
			},
		};
		const database = (name: string) =>
			defineComponent({
				kind: "Db",
				name,
				lifetime,
				resources: [pool],
				start: () => {
					log.push(`start ${name}`);
				},
				stop: () => {
					log.push(`stop ${name}`);
				},
				steps: (make) => ({
					ask: () =>
						make.action(() => {
							if (log.includes("dispose")) throw new Error("the pool is closed");
						}),
				}),
			});
		const run = (...components: Array<ReturnType<typeof database>>) =>
			new TestScenario({ name: "s", components }).run(
				testCase("asks", (test) => {
					for (const component of components) test.use(component).ask();
				})
			);
		return { log, pool, database, run };
	}

	it.each([
		"file",
		"run",
	] as const)('T-30: lifetime "%s": open over three scenarios, closed once by stopKept()', async (lifetime) => {
		const { log, database, run } = scene(lifetime);
		const [one, two] = [database("one"), database("two")];

		const results = [await run(one, two), await run(two), await run(one)];

		expect(results.map(({ passed }) => passed)).toEqual([true, true, true]);
		expect(log).toEqual(["start one", "start two"]);

		expect(await stopKept(lifetime)).toEqual([]);
		await stopKept(lifetime);

		expect(log.slice(2, 4).sort()).toEqual(["stop one", "stop two"]);
		expect(log.slice(4)).toEqual(["dispose"]);
	});

	it("T-30: a component of one scenario cannot share what a kept one holds", async () => {
		const { log, pool, database, run } = scene("file");
		await run(database("one"));
		const other = defineComponent({ kind: "Db", name: "other", resources: [pool], steps: () => ({}) });

		const code = await new TestScenario({ name: "s", components: [other] })
			.run(
				testCase("x", (test) => {
					test.use(other);
				})
			)
			.then(
				({ testCases }) => testCases[0].failure?.code,
				(error: unknown) => Object(error).code
			);

		expect(code).toBe("ERR_INVALID_OPTION");
		expect(log).toEqual(["start one"]);
	});

	const adapterOf = (closed: string[], name: string) => ({
		dispose: async () => {
			closed.push(name);
			if (name === "bad") throw new Error("still busy");
		},
	});
	const kept = (closed: string[], name: string, start?: () => void) =>
		defineComponent({
			kind: "Db",
			name,
			lifetime: "file",
			resources: [adapterOf(closed, name)],
			start,
			steps: (make) => ({
				go: (check?: () => unknown) =>
					make.action(async () => {
						await check?.();
					}),
			}),
		});
	const runOne = (component: ReturnType<typeof kept>, check?: () => unknown) =>
		new TestScenario({ name: "s", components: [component] }).run(
			testCase("x", (test) => test.use(component).go(check))
		);

	it("T-30: the scenario closes it when the kept component does not start", async () => {
		const closed: string[] = [];
		const never = kept(closed, "never", () => {
			throw new Error("no database");
		});

		await runOne(never);

		expect(closed).toEqual(["never"]);
	});

	it("T-30: stopKept() in the middle of a scenario leaves it to that scenario, which closes it once", async () => {
		const closed: string[] = [];
		const later = kept(closed, "later");
		await runOne(later);
		let inTheMiddle: string[] | undefined;

		const result = await runOne(later, async () => {
			await stopKept("file");
			inTheMiddle = [...closed];
		});

		expect(result.testCases[0].error).toBeUndefined();
		expect(inTheMiddle).toEqual([]);
		expect(closed).toEqual(["later"]);
		await stopKept("file");
		expect(closed).toEqual(["later"]);
	});

	it("T-30: stopKept() gives the error of dispose()", async () => {
		const closed: string[] = [];
		await runOne(kept(closed, "bad"));

		const errors = await stopKept("file");

		expect(errors).toHaveLength(1);
		expect(errors[0].message).toMatch(/Db "bad"[\s\S]*still busy/);
	});
});

describe("T-30: state() of expose without a running component", () => {
	it("T-30: it says so before the start and after the stop", async () => {
		let ask: () => unknown = () => undefined;
		const box = defineComponent({
			kind: "Box",
			name: "box",
			start: () => 5,
			expose: (state) => {
				ask = state;
				return {};
			},
			steps: (make) => ({ go: () => make.action(() => {}) }),
		});

		expect(ask).toThrow('Box "box" is not started');
		expect(ask).toThrow("state() needs a running component");

		await new TestScenario({ name: "s", components: [box] }).run(testCase("one", (test) => test.use(box).go()));

		expect(ask).toThrow('Box "box" is not started (state: stopped), state() needs a running component');
	});
});

describe("T-30: a broken stream of a mock", () => {
	const options = () => ({ protocol: new HttpProtocol(), listenAddress: { host: "127.0.0.1", port: 0 } });
	const route = { method: "GET", path: "/a" } as const;
	const broken = () =>
		new ReadableStream({
			start: (controller) => {
				setTimeout(() => controller.error(new Error("the stream broke")), 20);
			},
		});

	/** Reads the answer, and gives the mock the time to hear of its end */
	const read = async (port: number) => {
		const answer = await fetch(`http://127.0.0.1:${port}/a`, { signal: AbortSignal.timeout(300) }).catch(
			() => undefined
		);
		await answer?.text().catch(() => "");
		await sleep(120);
	};
	const seen = ({ status, error = "" }: TestCaseResult) => ({ status, isTold: error.includes("the stream broke") });

	it("T-30: it breaks the test case as with the native Server", async () => {
		const native = new Server("mock", options());
		const rebuilt = kitServer("mock", options());

		const first = await new TestScenario({ name: "s", components: [native] }).run(
			testCase("one", (test) => {
				test
					.use(native)
					.onRequest("a", route)
					.mockResponse(() => ({ code: 200, body: broken() }));
				act(test, () => read(native.address.port));
			})
		);
		const second = await new TestScenario({ name: "s", components: [rebuilt] }).run(
			testCase("one", (test) => {
				test
					.use(rebuilt)
					.onRequest("a", route)
					.mockResponse(() => ({ code: 200, body: broken() }));
				act(test, () => read(rebuilt.address.port));
			})
		);

		expect(seen(first.testCases[0])).toEqual({ status: "broken", isTold: true });
		expect(seen(second.testCases[0])).toEqual(seen(first.testCases[0]));
	});
});

describe("T-30: a stream of a mock that never ends", () => {
	it("T-30: the rebuilt Server warns in stepsEnded() and stops it", async () => {
		let isCancelled = false;
		const body = new ReadableStream({
			cancel: () => {
				isCancelled = true;
			},
		});
		const server = kitServer("mock", { protocol: new HttpProtocol(), listenAddress: { host: "127.0.0.1", port: 0 } });
		const scenario = new TestScenario({ name: "s", components: [server] });

		const { testCases } = await scenario.run(
			testCase("one", (test) => {
				test
					.use(server)
					.onRequest("a", { method: "GET", path: "/a" })
					.mockResponse(() => ({ code: 200, body }));
				act(test, async () => {
					const url = `http://127.0.0.1:${server.address.port}/a`;
					const answer = await fetch(url, { signal: AbortSignal.timeout(100) }).catch(() => undefined);
					await answer?.text().catch(() => "");
				});
			})
		);

		expect(testCases[0].warnings.map(({ code }) => code)).toEqual(["server/OPEN_STREAM"]);
		expect(testCases[0].warnings[0].message).toMatch(/the answer to "[^"]*a" has not ended/);
		await sleep(50);
		expect(isCancelled).toBe(true);
	});
});
