/** The end of a test case of testurio/extend: hints of its waits, resume(), and what is asked, with its limits */

import { setTimeout as sleep } from "node:timers/promises";
import { inspect } from "node:util";
import {
	type IAsyncClientAdapter,
	type ResultAttachment,
	stopKept,
	type TestCaseBuilder,
	type TestResult,
	TestScenario,
	type TestScenarioConfig,
	testCase,
} from "testurio";
import { defineComponent, event, moduleError } from "testurio/extend";
import { afterEach, describe, expect, it } from "vitest";
import { newAddress, newClient, newServer } from "../helpers/async-pairs";
import { MemoryProtocol } from "../helpers/memory-protocol";
import { readable } from "../helpers/readable";

const textOf = (error: unknown) => readable(error instanceof Error ? error.message : String(error ?? ""));
const REAL = import.meta.filename;
afterEach(async () => {
	await stopKept();
});

describe("a wait for what came before its test case", () => {
	const connected = event<number>("connected");
	const mail = event<string>("mail");
	const HINT = "came before this test case began";
	const newBox = (lifetime: "scenario" | "run" = "scenario", role: "client" | "server" = "client") =>
		defineComponent({
			kind: "Box",
			name: "box",
			role,
			lifetime,
			start: async ({ emit }) => {
				await emit(connected, 7);
				await emit(mail.of("ann"), "hello");
				return emit;
			},
			steps: (make) => ({
				waitConnected: () => make.wait(connected).timeout(60),
				waitOther: () => make.wait(connected, { matcher: (n) => n === 0 }).timeout(60),
				waitMail: (to: string) => make.wait(mail.of(to)).timeout(60),
				onMail: (to: string) => make.on(mail.of(to)),
				say: (to: string) =>
					make.action(async ({ state }) => {
						await state(mail.of(to), "again");
					}),
				sayHere: (to: string) =>
					make.action(async ({ emit }) => {
						await emit(mail.of(to), "only here");
					}),
				connect: () =>
					make.action(async ({ state }) => {
						await state(connected, 8);
					}),
			}),
		});
	type NewBox = ReturnType<typeof newBox>;
	const run = async (box: NewBox, ...bodies: Array<(test: TestCaseBuilder) => void>) => {
		const [first, ...rest] = bodies.map((body, index) => testCase(`case ${index}`, body));
		const { testCases } = await new TestScenario({ name: "s", components: [box] }).run([first, ...rest]);
		return testCases.map(({ error }) => textOf(error));
	};

	it("is told in the text of its timeout, with what to do", async () => {
		const box = newBox();

		const [error, named, other] = await run(
			box,
			(test) => test.use(box).waitConnected(),
			(test) => test.use(box).waitMail("ann"),
			(test) => test.use(box).waitMail("bob")
		);

		expect(error).toContain("Arrived instead: nothing");
		expect(error).toContain(`Fix: connected ${HINT}`);
		expect(error).toContain("hooksReady()");
		expect(named).toContain(`Fix: mail "ann" ${HINT}`);
		expect(other).not.toContain(HINT);
	});

	it("is not told when one came in the test case and the matcher refused it", async () => {
		const box = newBox();

		const [error] = await run(box, (test) => {
			test.use(box).connect();
			test.use(box).waitOther();
		});

		expect(error).toContain("did not accept it");
		expect(error).not.toContain(HINT);
	});

	it("is not told for an event that another test case got", async () => {
		const box = newBox();

		const [, error] = await run(
			box,
			(test) => {
				test.use(box).onMail("bob");
				test.use(box).say("bob");
			},
			(test) => test.use(box).waitMail("bob")
		);

		expect(error).toContain("Timeout after");
		expect(error).not.toContain(HINT);
	});

	it("is not told for an event that belonged to another test case", async () => {
		const box = newBox();

		const [, error] = await run(
			box,
			(test) => test.use(box).sayHere("bob"),
			(test) => test.use(box).waitMail("bob")
		);

		expect(error).toContain("Timeout after");
		expect(error).not.toContain(HINT);
	});

	it("is told in the next scenario of a kept component, and forgotten with its stop", async () => {
		let isFirst = true;
		const early = defineComponent({
			kind: "Box",
			name: "box",
			lifetime: "run",
			start: async ({ emit }) => {
				if (isFirst) await emit(connected, 7);
				isFirst = false;
			},
			steps: (make) => ({ waitConnected: () => make.wait(connected).timeout(40) }),
		});
		const once = async () => {
			const scenario = new TestScenario({ name: "s", components: [early] });
			const { testCases } = await scenario.run(testCase("one", (test) => test.use(early).waitConnected()));
			return textOf(testCases[0].error).includes(HINT);
		};

		const [first, second] = [await once(), await once()];
		await stopKept();

		expect([first, second, await once()]).toEqual([true, true, false]);
	});

	it("is told for what came in the same scenario, and not in the next one of a kept component", async () => {
		const box = newBox("run");
		const scenario = async (...bodies: Array<(test: TestCaseBuilder) => void>) => (await run(box, ...bodies)).at(-1);
		const wait = (test: TestCaseBuilder) => test.use(box).waitMail("bob");

		const same = await scenario((test) => test.use(box).say("bob"), wait);
		const next = await scenario(wait);

		expect(same).toContain(`Fix: mail "bob" ${HINT}`);
		expect(next).toContain("Timeout after");
		expect(next).not.toContain(HINT);
	});

	it("is told in the next scenario for what start() has emitted, also when it came again in the first one", async () => {
		const box = newBox("run");
		const wait = (test: TestCaseBuilder) => test.use(box).waitConnected();

		await run(box, (test) => test.use(box).connect());
		const [error] = await run(box, wait);

		expect(error).toContain(`Fix: connected ${HINT}`);
	});
});

describe("an error of the module in a call() that is repeated", () => {
	it("the text has its words and its fix, and the cause has its code", async () => {
		const box = defineComponent({
			kind: "Box",
			name: "box",
			steps: (make) => ({
				lid: () =>
					make.call("lid", (): string => {
						throw moduleError("box/STUCK", "the lid is stuck", { fix: "use oil." });
					}),
			}),
		});
		const scenario = new TestScenario({ name: "s", components: [box] });

		const poll = (name: string, retryOnError: boolean) =>
			testCase(name, (test) => {
				test
					.use(box)
					.lid()
					.retry(() => false, { timeout: 40, interval: 5, retryOnError });
			});
		const { testCases } = await scenario.run([poll("one", true), poll("two", false)]);

		expect(testCases[1].failure?.code).toBe("box/STUCK");
		const { failure, error } = testCases[0];
		expect(failure?.code).toBe("ERR_RETRY_TIMEOUT");
		expect(textOf(error)).toContain("last error: the lid is stuck\n  Fix: use oil.");
		expect(failure?.error).toMatchObject({ cause: { code: "box/STUCK" } });
	});
});

describe("resume() and what is asked at the end", () => {
	it("an error of resume() breaks the test cases of its scenario", async () => {
		const box = defineComponent({
			kind: "Box",
			name: "box",
			lifetime: "run",
			resume: () => {
				throw moduleError("box/GONE", "the box is gone");
			},
			steps: (make) => ({ go: () => make.action(() => {}) }),
		});
		const once = () =>
			new TestScenario({ name: "s", components: [box] }).run(testCase("one", (test) => test.use(box).go()));

		const [first, second] = [await once(), await once()];

		expect(first.passed).toBe(true);
		expect(second.testCases[0].status).toBe("broken");
		expect(textOf(second.testCases[0].error)).toContain("the box is gone");
	});

	it("resume() gets the state, and is not called at the start", async () => {
		const seen: number[] = [];
		const box = defineComponent({
			kind: "Box",
			name: "box",
			lifetime: "run",
			start: () => 7,
			resume: (state) => {
				seen.push(state);
			},
			steps: (make) => ({ go: () => make.action(() => {}) }),
		});
		const once = () =>
			new TestScenario({ name: "s", components: [box] }).run(testCase("one", (test) => test.use(box).go()));

		await once();
		expect(seen).toEqual([]);
		await once();
		expect(seen).toEqual([7]);
	});

	it("a file that a step of init() attaches after the end of the scenario is a warning of Node", async () => {
		const seen: string[] = [];
		const onWarning = ({ message }: Error) => {
			seen.push(message);
		};
		process.on("warning", onWarning);
		const box = defineComponent({
			kind: "Box",
			name: "box",
			steps: (make) => ({
				go: () =>
					make.action(({ attach }) => {
						setTimeout(() => attach({ name: "Log", contentType: "text/plain", path: REAL }), 60);
					}),
			}),
		});
		const scenario = new TestScenario({ name: "s", components: [box] });
		scenario.init((test) => test.use(box).go());

		await scenario.run(testCase("one", () => {}));
		await sleep(90);
		process.off("warning", onWarning);

		expect(seen.filter((message) => message.includes('its file "Log" came after the end'))).toHaveLength(1);
	});

	it("a file that a step of init() attaches during the next scenario of a kept component is a warning of that run", async () => {
		const open: Array<(name: string) => void> = [];
		const box = defineComponent({
			kind: "Box",
			name: "box",
			lifetime: "run",
			steps: (make) => ({
				keep: () =>
					make.action(({ attach }) => {
						open.push((name) => attach({ name, contentType: "text/plain", path: REAL }));
					}),
				attachWithFirst: (name: string) => make.action(() => open[0](name)),
				attachWithLast: (name: string) => make.action(() => open.at(-1)?.(name)),
			}),
		});
		const once = (body: (test: TestCaseBuilder) => void) => {
			const scenario = new TestScenario({ name: "s", components: [box] });
			scenario.init((test) => test.use(box).keep());
			return scenario.run(testCase("one", body));
		};
		const told = ({ warnings }: TestResult) => warnings.map(({ code, message }) => `${code} ${message}`);

		const first = await once((test) => test.use(box).attachWithFirst("Own"));
		const second = await once((test) => {
			test.use(box).attachWithFirst("Late");
			test.use(box).attachWithLast("Own");
		});

		// init() has no result that could show a file
		expect(told(first)).toEqual([expect.stringMatching(/^WARN_FILE_NOT_SHOWN .*"Own"/)]);
		expect(told(second)).toHaveLength(2);
		expect(told(second)).toContainEqual(
			expect.stringMatching(/^WARN_MODULE_FAILED Box "box" failed in keep\(\): its file "Late" came after the end/)
		);
		expect(told(second)).toContainEqual(expect.stringMatching(/^WARN_FILE_NOT_SHOWN .*"Own"/));
	});

	it("values of `secrets` are not shown in an error of resume()", async () => {
		const box = defineComponent({
			kind: "Box",
			name: "box",
			lifetime: "run",
			secrets: ["pin"],
			resume: () => {
				expect({ pin: "4711", door: "open" }).toEqual({ pin: "4712", door: "shut" });
			},
			steps: (make) => ({ go: () => make.action(() => {}) }),
		});
		const once = () =>
			new TestScenario({ name: "s", components: [box] }).run(testCase("one", (test) => test.use(box).go()));

		await once();
		const { testCases } = await once();

		expect(testCases[0].status).toBe("broken");
		expect(textOf(testCases[0].error)).toContain("shut");
		expect(inspect(testCases[0], { depth: 9 })).not.toMatch(/471[12]/);
	});

	it("one error object of a kept component breaks a test case of each scenario, once", async () => {
		const gone = moduleError("box/GONE", "the box is gone");
		const box = defineComponent({
			kind: "Box",
			name: "box",
			lifetime: "run",
			start: ({ fail }) => fail,
			steps: (make) => ({ trip: () => make.action(({ state }) => state(gone)) }),
		});
		const once = () =>
			new TestScenario({ name: "s", components: [box] }).run(
				testCase("one", (test) => {
					test.use(box).trip();
					test.use(box).trip();
				})
			);

		const [first, second] = [await once(), await once()];

		for (const { testCases, warnings } of [first, second]) {
			expect(testCases[0].status).toBe("broken");
			expect(textOf(testCases[0].error).split("the box is gone")).toHaveLength(2);
			expect(warnings).toEqual([]);
		}
		expect(second.testCases[0].failure?.error).not.toBe(first.testCases[0].failure?.error);
	});

	it("what a component without a step says late has the name of the test case", async () => {
		const logs = defineComponent({
			kind: "Logs",
			name: "logs",
			steps: () => ({}),
			stepsEnded: ({ warn, testCase: { name } }) => {
				if (name === "one") setTimeout(() => warn("logs/LATE", "late"), 10);
			},
		});
		const box = defineComponent({
			kind: "Box",
			name: "box",
			steps: (make) => ({ wait: () => make.action(() => sleep(50)) }),
		});
		const scenario = new TestScenario({ name: "s", components: [logs, box] });

		const { warnings } = await scenario.run([
			testCase("one", () => {}),
			testCase("two", (test) => test.use(box).wait()),
		]);

		expect(warnings.map(({ message }) => message)).toEqual(['Logs "logs": late (after the end of test case "one")']);
	});

	it("values of `secrets` are not shown in an error of stepsEnded()", async () => {
		const box = defineComponent({
			kind: "Box",
			name: "box",
			secrets: ["pin"],
			stepsEnded: () => {
				expect({ pin: "4711" }).toEqual({ pin: "4712" });
			},
			steps: (make) => ({ go: () => make.action(() => {}) }),
		});

		const { testCases } = await new TestScenario({ name: "s", components: [box] }).run(
			testCase("one", (test) => test.use(box).go())
		);

		expect(testCases[0].warnings.map(({ code }) => code)).toEqual(["WARN_MODULE_FAILED"]);
		expect(JSON.stringify(testCases[0].warnings)).not.toMatch(/471[12]/);
	});
});

describe("an error of fail() that no wait has got", () => {
	const newBox = () =>
		defineComponent({
			kind: "Box",
			name: "box",
			start: ({ fail }) => ({ fail }),
			steps: (make) => ({
				lose: () =>
					make.action(async ({ fail }) => {
						fail(new Error("read ECONNRESET"));
					}),
				loseAll: () => make.action(({ state }) => state.fail(new Error("read ECONNRESET"))),
				both: () =>
					make.action(({ fail }) => {
						const error = new Error("read ECONNRESET");
						fail(error);
						throw error;
					}),
			}),
		});
	const errorOf = async (step: "lose" | "loseAll" | "both") => {
		const box = newBox();
		const scenario = new TestScenario({ name: "s", components: [box] });
		const { testCases } = await scenario.run(testCase("one", (test) => test.use(box)[step]()));
		return textOf(testCases[0].error);
	};

	it("names the test case and the component", async () => {
		expect(await errorOf("lose")).toBe('read ECONNRESET\n  At: test case "one", Box "box"');
	});

	it("names the component when it came from start()", async () => {
		expect(await errorOf("loseAll")).toBe('read ECONNRESET\n  At: Box "box"');
	});

	it("names the step when the step throws it too", async () => {
		expect(await errorOf("both")).toMatch(/^read ECONNRESET\n {2}At: test case "one", step 1\/1 both\(\), Box "box", /);
	});
});

describe("testCaseFailed() and stepsEnded() with failOnWarnings, and their limit", () => {
	type Tools = { warn(code: string, text: string): void; attach(file: ResultAttachment): void };
	const newBox = (
		log: string[],
		{ failed, ended }: { failed?: (tools: Tools) => unknown; ended?: (tools: Tools) => unknown },
		name = "box"
	) => {
		return defineComponent({
			kind: "Box",
			name,
			testCaseFailed: async (tools) => {
				log.push(`${name} failed`);
				await failed?.(tools);
			},
			stepsEnded: async (tools) => {
				log.push(`${name} ended ${tools.failed}`);
				await ended?.(tools);
			},
			steps: (make) => ({
				go: () => make.action(() => {}),
				note: () => make.action(({ warn }) => warn("box/NOTE", "low on ink")),
				break: () =>
					make.action(() => {
						throw new Error("stuck");
					}),
				onMail: () => make.on(event<string>("mail")),
			}),
		});
	};
	const once = async (
		components: ReturnType<typeof newBox>[],
		body: (test: TestCaseBuilder) => void,
		config: Partial<TestScenarioConfig> = { failOnWarnings: true }
	) => {
		const scenario = new TestScenario({ name: "s", ...config, components });
		return (await scenario.run(testCase("one", body))).testCases[0];
	};
	const note = ({ warn }: Tools) => warn("box/NOTE", "unread mail");

	it("a warning of stepsEnded() fails the test case, and testCaseFailed() is not called (D-17)", async () => {
		const log: string[] = [];
		const box = newBox(log, { ended: note });

		const { status, error } = await once([box], (test) => test.use(box).go());

		expect(status).toBe("failed");
		expect(textOf(error)).toContain("unread mail");
		expect(log).toEqual(["box ended false"]);
	});

	it.each([
		["a step", (box: ReturnType<typeof newBox>, test: TestCaseBuilder) => test.use(box).note()],
		["testurio", (box: ReturnType<typeof newBox>, test: TestCaseBuilder) => void test.use(box).onMail()],
	])("a warning of %s is told to it, also when stepsEnded() has one too", async (_, warned) => {
		const log: string[] = [];
		const box = newBox(log, { ended: note });

		const { status } = await once([box], (test) => {
			warned(box, test);
			test.use(box).go();
		});

		expect(status).toBe("failed");
		expect(log).toEqual(["box ended false", "box failed"]);
	});

	it("without failOnWarnings nobody is told of a warning", async () => {
		const log: string[] = [];
		const box = newBox(log, {});

		const { status } = await once([box], (test) => test.use(box).note(), {});

		expect(status).toBe("passed");
		expect(log).toEqual(["box ended false"]);
	});

	const never = () => new Promise(() => {});
	const slow = async ({ attach }: Tools) => {
		await sleep(30);
		attach({ name: "Picture", contentType: "text/plain", path: REAL });
	};

	it("a testCaseFailed() that never ends leaves stepsEnded() its time", async () => {
		const box = newBox([], { failed: never, ended: slow });
		const other = newBox([], { ended: slow }, "other");
		const begun = performance.now();

		const { warnings, attachments } = await once([box, other], (test) => test.use(box).break(), { stopTimeout: 800 });

		expect(performance.now() - begun).toBeLessThan(600);
		expect(warnings.map(({ message }) => message)).toEqual([
			'Box "box" failed in testCaseFailed(): no answer within 320 ms.',
		]);
		expect(attachments).toHaveLength(2);
	});

	it("a stepsEnded() that never ends leaves testCaseFailed() its time", async () => {
		const log: string[] = [];
		const box = newBox(log, { failed: slow, ended: never });

		const { warnings, attachments } = await once([box], (test) => test.use(box).note(), {
			stopTimeout: 800,
			failOnWarnings: true,
		});

		expect(log).toEqual(["box ended false", "box failed"]);
		expect(warnings.map(({ message }) => message)).toEqual([
			'Box "box": low on ink',
			'Box "box" failed in stepsEnded(): no answer within 320 ms.',
		]);
		expect(attachments).toHaveLength(1);
	});

	it("the second one gets all that the first one has left", async () => {
		const box = newBox([], { ended: never });

		const { warnings } = await once([box], (test) => test.use(box).break(), { stopTimeout: 800 });

		const [, ms] = /stepsEnded\(\): no answer within (\d+) ms/.exec(warnings[0].message) ?? [];
		expect(Number(ms)).toBeGreaterThan(300);
	});

	it("two that never end share one half of stopTimeout", async () => {
		const box = newBox([], { failed: never, ended: never });
		const begun = performance.now();

		const { warnings } = await once([box], (test) => test.use(box).break(), { stopTimeout: 800 });

		expect(performance.now() - begun).toBeLessThan(600);
		const limits = warnings.map(({ message }) => Number(/no answer within (\d+) ms/.exec(message)?.[1]));
		expect(limits).toHaveLength(2);
		expect(limits[0]).toBe(320);
		expect(limits[1]).toBeLessThanOrEqual(80);
	});

	it.each([
		["testCaseFailed", "break"],
		["stepsEnded", "go"],
		["stepsEnded", "break"],
	] as const)("the only %s() of the test case has the whole half, after %s()", async (method, step) => {
		const alone = defineComponent({
			kind: "Box",
			name: "box",
			[method]: never,
			steps: (make) => ({
				go: () => make.action(() => {}),
				break: () =>
					make.action(() => {
						throw new Error("stuck");
					}),
			}),
		});
		const scenario = new TestScenario({ name: "s", components: [alone], stopTimeout: 800 });

		const { testCases } = await scenario.run(testCase("one", (test) => test.use(alone)[step]()));

		expect(testCases[0].warnings.map(({ message }) => message)).toEqual([
			`Box "box" failed in ${method}(): no answer within 400 ms.`,
		]);
	});

	it("with stopTimeout: 0 there is no limit", async () => {
		const box = newBox([], { failed: slow, ended: slow });

		const { warnings, attachments } = await once([box], (test) => test.use(box).break(), { stopTimeout: 0 });

		expect(warnings).toEqual([]);
		expect(attachments).toHaveLength(2);
	});
});

describe("an ending that a proxy hears of before its client", () => {
	it.each([
		["before after(), when the client has seen it", 0, false, ["failed open", "after", "ended true open", "close"]],
		["at the end, when it has not", 1500, false, ["after", "ended false open", "failed open", "close"]],
		["not at all, when the client expects it", 150, true, ["after", "ended false open", "close"]],
	])("the module is told %s, and its part is still open", async (_, hold, isExpected, expected) => {
		const protocol = new MemoryProtocol();
		const [backendAddress, address] = [await newAddress(), await newAddress()];
		const server = await protocol.createServer({ listenAddress: backendAddress });
		let connection: IAsyncClientAdapter | undefined;
		server.onConnection((accepted) => {
			connection = accepted;
		});
		const proxy = newServer("proxy", address, { protocol, targetAddress: backendAddress });
		const client = newClient("cli", address, { protocol });
		const log: string[] = [];
		const box = defineComponent({
			kind: "Box",
			name: "box",
			testCase: { open: () => "part", close: () => log.push("close") },
			testCaseFailed: ({ own }) => log.push(`failed ${own ? "open" : "no part"}`),
			stepsEnded: ({ own, failed }) => log.push(`ended ${failed} ${own ? "open" : "no part"}`),
			steps: (make) => ({
				reset: () =>
					make.action(async ({ own }) => {
						await own();
						await sleep(30);
						await connection?.send({ type: "pong", payload: { n: 1 } });
						await connection?.close({ code: 1, error: new Error("reset by the backend") });
						await sleep(20);
					}),
				after: () =>
					make.action(() => {
						log.push("after");
					}),
			}),
		});
		const scenario = new TestScenario({ name: "s", components: [box, proxy, client] });

		const { testCases } = await scenario.run(
			testCase("one", (test) => {
				// The end of the connection waits behind this event
				test.use(proxy).onEvent("pong").delay(hold);
				test.use(client).connect();
				test.use(box).reset();
			}).after((test) => {
				if (isExpected) test.use(client).waitDisconnect().timeout(1000);
				test.use(box).after();
			})
		);

		expect(log).toEqual(expected);
		expect(textOf(testCases[0].error).includes("reset by the backend")).toBe(!isExpected);
	});
});
