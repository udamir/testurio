/**
 * The life of a component of testurio/extend and of the part that it has for one test case: what each function does
 * in each phase, the limits at the end, who is asked, and what becomes of what comes late.
 */

import { setTimeout as sleep } from "node:timers/promises";
import { type ResultAttachment, type TestCaseBuilder, TestScenario, type TestScenarioConfig, testCase } from "testurio";
import { defineComponent, event, type ModuleContext, type StepRun } from "testurio/extend";
import { describe, expect, it, onTestFinished } from "vitest";
import { readable } from "../helpers/readable";

const REAL = import.meta.filename;
const line = event<string, string>("line");
const slow = event<string>("slow");
const door = event<string, never, { id: number }>("door");

const textOf = (error: unknown) => readable(error instanceof Error ? error.message : String(error ?? ""));
const codes = (list: ReadonlyArray<{ code: string }> = []) => list.map(({ code }) => code);
const messages = (list: ReadonlyArray<{ message: string }> = []) =>
	list.map(({ message }) => readable(message)).join("\n");
const times = (text: string, part: string) => text.split(part).length - 1;

/** The warnings of Node while the test runs, with their code */
function nodeWarnings(): string[] {
	const seen: string[] = [];
	const onWarning = (warning: Error) => {
		seen.push(`${Object(warning).code} ${warning.message}`);
	};
	process.on("warning", onWarning);
	onTestFinished(() => {
		process.off("warning", onWarning);
	});
	return seen;
}

interface Own {
	id: string;
}
type Run = StepRun<undefined, Own>;
type Attach = (file: ResultAttachment) => void;

type Phase = "step" | "after" | "handler" | "failed" | "ended" | "close" | "late" | "gone";
const PHASES: Phase[] = ["step", "after", "handler", "failed", "ended", "close", "late", "gone"];
interface Tools {
	attach?: Attach;
	own?: Own;
}

/** Calls `call` in one phase of a test case that fails. A second test case runs after it */
async function at(phase: Phase, call: (run: Run, tools: Tools) => unknown) {
	let run: Run | undefined;
	let answer = "";
	let attach: Attach | undefined;
	const node = nodeWarnings();
	const now = async (current: Phase, tools: Tools = {}) => {
		if (phase !== current || !run) return;
		try {
			const got: unknown = await call(run, { attach, ...tools });
			const kind = Object(got).kind;
			if (kind) answer = kind === "answer" ? `answer ${Object(got).answer}` : kind;
			else answer = JSON.stringify(got) ?? "undefined";
		} catch (error) {
			answer = `rejects ${Object(error).code}`;
		}
	};
	const box = defineComponent({
		kind: "Box",
		name: "box",
		testCase: { open: (): Own => ({ id: "part" }), close: () => now("close") },
		steps: (make) => ({
			use: () =>
				make.action(async (given) => {
					run = given;
					await given.own();
				}),
			call: (which: Phase) => make.action(() => now(which)),
			wait: (ms: number) => make.action(() => sleep(ms)),
			fail: () =>
				make.action(() => {
					throw new Error("stuck");
				}),
			// A handler of the test still runs when all steps have ended, and an action has work that goes on
			onSlow: () => {
				make.on(slow).assert(() => sleep(40).then(() => true));
			},
			later: () =>
				make.action(({ emit, fail }) => {
					emit(slow, "x").catch(fail);
					setTimeout(() => void now("handler"), 20);
				}),
			onLine: (who: string) => {
				make.on(line, { methods: ({ answer }) => ({ say: () => answer(() => who) }) }).say();
			},
		}),
		testCaseFailed: (failed) => {
			attach ??= failed.attach;
			return now("failed", { own: failed.own, attach: failed.attach });
		},
		stepsEnded: (ended) =>
			ended.testCase.name === "one" ? now("ended", { own: ended.own, attach: ended.attach }) : undefined,
	});
	const scenario = new TestScenario({ name: "s", components: [box] });
	scenario.init((test) => test.use(box).onLine("init"));
	const result = await scenario.run([
		testCase("one", (test) => {
			const steps = test.use(box);
			steps.onLine("test");
			steps.onSlow();
			steps.use();
			steps.call("step");
			steps.fail();
		}).after((test) => {
			test.use(box).call("after");
			test.use(box).later();
		}),
		testCase("two", (test) => {
			test.use(box).call("late");
			test.use(box).wait(20);
		}),
	]);
	await now("gone");
	await sleep(10);
	const [one, two] = result.testCases;
	const has = (value: string) =>
		[
			textOf(one.error).includes(value) && "error",
			messages(one.warnings).includes(value) && "warning",
			one.attachments?.some(({ name }) => name === value) && "file",
			messages(result.warnings).includes(value) && "run",
			node.some((message) => message.includes(value)) && "node",
			two.status !== "passed" && "TWO",
		]
			.filter(Boolean)
			.join("+") || "nowhere";
	return { answer, has };
}

async function row(
	call: (run: Run, tools: Tools) => unknown,
	read: (seen: Awaited<ReturnType<typeof at>>) => string
): Promise<Record<string, string>> {
	const cells: Record<string, string> = {};
	// One after another, because the warnings of Node belong to the process
	for (const phase of PHASES) cells[phase] = read(await at(phase, call));
	return cells;
}
/** One cell for each phase, in the order of PHASES */
const cells = (...all: string[]) => Object.fromEntries(PHASES.map((phase, index) => [phase, all[index]]));
const mark = (name: string): ResultAttachment => ({ name, contentType: "text/plain", path: REAL });

const PART = '{"id":"part"}';
const ENDED = "rejects ERR_TEST_CASE_ENDED";
const UNKNOWN = "rejects ERR_NAME_UNKNOWN";

describe("T-11: each cell of the table of the life of a part", () => {
	it("T-11: own()", async () => {
		const seen = await row(
			(run) => run.own(),
			({ answer }) => answer
		);

		expect(seen).toEqual(cells(PART, PART, PART, PART, PART, ENDED, ENDED, ENDED));
	});

	it("T-11: testCaseFailed() and stepsEnded() get the part that is open", async () => {
		const seen = await row(
			(_, { own }) => own,
			({ answer }) => answer
		);

		expect([seen.failed, seen.ended]).toEqual([PART, PART]);
	});

	it("T-11: emit()", async () => {
		const seen = await row(
			(run) => run.emit(line, "x"),
			({ answer }) => answer
		);

		const test = "answer test";
		expect(seen).toEqual(cells(test, test, test, test, test, "answer init", "answer init", "pass"));
	});

	it("T-11: from()", async () => {
		const seen = await row(
			(run) => run.from(door, "a"),
			({ answer }) => answer
		);

		expect(seen).toEqual(cells(UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, ENDED, ENDED, ENDED));
	});

	it.each([
		["fail()", (run: Run) => run.fail(new Error("MARK")), ["error", "error", "error", "error", "error", "error"]],
		[
			"warn()",
			(run: Run) => run.warn("box/X", "MARK"),
			["warning", "warning", "warning", "warning", "warning", "warning"],
		],
		["attach() of a step", (run: Run) => run.attach(mark("MARK")), ["file", "file", "file", "file", "file", "file"]],
		[
			"track() of work that is rejected a bit later",
			(run: Run) =>
				run.track(
					sleep(1).then(() => {
						throw new Error("MARK");
					})
				),
			["error", "error", "error", "error", "run", "run"],
		],
	])("T-11: %s", async (_, call, inside) => {
		const seen = await row(call, ({ has }) => has("MARK"));

		expect(seen).toEqual(cells(...inside, "run", "node"));
	});

	it("T-11: attach() of testCaseFailed() and stepsEnded()", async () => {
		const seen = await row(
			(_, { attach }) => attach?.(mark("MARK")),
			({ has }) => has("MARK")
		);

		expect([seen.failed, seen.ended, seen.close, seen.late, seen.gone]).toEqual([
			"file",
			"file",
			"warning",
			"run",
			"node",
		]);
	});

	it("T-11: signal", async () => {
		const seen = await row(
			(run) => run.signal.aborted,
			({ answer }) => answer
		);

		expect(seen).toEqual(cells("false", "false", "false", "false", "false", "true", "true", "true"));
	});
});

interface Wishes {
	open?: (context: ModuleContext) => Promise<void>;
	close?: () => void;
	stepsEnded?: () => unknown;
	testCaseFailed?: () => unknown;
	start?: (context: ModuleContext) => void;
	stop?: () => void;
}

/** A component that writes down what is called, and does what the test wishes */
function newBox(wishes: Wishes = {}, log: string[] = [], name = "box") {
	return defineComponent({
		kind: "Box",
		name,
		start: (context) => {
			wishes.start?.(context);
			return context;
		},
		stop: () => wishes.stop?.(),
		testCase: {
			open: async (context): Promise<Own> => {
				log.push("open");
				context.signal.addEventListener("abort", () => log.push("abort"));
				await wishes.open?.(context);
				return { id: context.testCase?.id ?? "init" };
			},
			close: () => {
				log.push("close");
				wishes.close?.();
			},
		},
		steps: (make) => ({
			use: () =>
				make.action(async ({ own }) => {
					await own();
				}),
			go: (run: (context: StepRun<ModuleContext, Own>) => unknown) => make.action((context) => run(context)),
			wait: (ms: number) => make.action(String(ms), () => sleep(ms)),
			fail: () =>
				make.action(() => {
					throw new Error("stuck");
				}),
			onLine: () => make.on(line, { methods: ({ answer }) => ({ reply: answer }) }),
		}),
		stepsEnded: async (ended) => {
			log.push(`ended ${ended.testCase.name} ${ended.failed} ${ended.own ? "open" : "no part"}`);
			await wishes.stepsEnded?.();
		},
		testCaseFailed: async (failed) => {
			log.push(`failed ${failed.testCase.name} ${failed.own ? "open" : "no part"}`);
			await wishes.testCaseFailed?.();
		},
	});
}
type Box = ReturnType<typeof newBox>;

function run(
	components: Box[],
	cases: Record<string, (test: TestCaseBuilder) => void>,
	config: Partial<TestScenarioConfig> = {}
) {
	const scenario = new TestScenario({ name: "s", ...config, components });
	return scenario.run(Object.entries(cases).map(([name, steps]) => testCase(name, steps)));
}

describe("T-11: who is asked at the end of a test case", () => {
	it("T-11: a component without a step in the test case is asked, with the name of the test case", async () => {
		const log: string[] = [];
		const asked = newBox({}, log, "logs");
		const other = newBox();

		const { testCases } = await run([asked, other], { "the order": (test) => test.use(other).fail() });

		expect(testCases[0].status).toBe("broken");
		expect(log).toEqual(["failed the order no part", "ended the order true no part"]);
	});

	it("T-11: after a test case that passes only stepsEnded() is called, with failed: false", async () => {
		const log: string[] = [];
		const box = newBox({}, log);

		await run([box], { one: (test) => test.use(box).use() });

		expect(log).toEqual(["open", "ended one false open", "abort", "close"]);
	});

	it("T-11: testCaseFailed() runs before after(), once, also when after() fails too", async () => {
		const log: string[] = [];
		const box = newBox({ testCaseFailed: () => log.push("asked") }, log);
		const scenario = new TestScenario({ name: "s", components: [box] });

		await scenario.run(
			testCase("one", (test) => test.use(box).fail()).after((test) => {
				test.use(box).go(() => log.push("after"));
				test.use(box).fail();
			})
		);

		expect(log.filter((entry) => entry === "asked")).toHaveLength(1);
		expect(log.indexOf("asked")).toBeLessThan(log.indexOf("after"));
	});

	it("T-11: a failure of close() breaks the test case, and nobody is asked any more", async () => {
		const log: string[] = [];
		const box = newBox(
			{
				close: () => {
					throw new Error("locked");
				},
			},
			log
		);

		const { testCases } = await run([box], { one: (test) => test.use(box).use() });

		expect(testCases[0].status).toBe("broken");
		expect(textOf(testCases[0].error)).toContain("locked");
		expect(log.filter((entry) => entry.startsWith("failed"))).toEqual([]);
	});

	it.each([
		["passes", {}, "passed"],
		["passes and has failOnWarnings", { failOnWarnings: true }, "failed"],
	])("T-11: an error of stepsEnded() of a test case that %s is a warning", async (_, config, status) => {
		const box = newBox({
			stepsEnded: () => {
				throw new Error("no copy");
			},
		});

		const { testCases } = await run([box], { one: (test) => test.use(box).use() }, config);

		expect(testCases[0].status).toBe(status);
		const told = textOf(testCases[0].error) || messages(testCases[0].warnings);
		expect(told).toContain('Box "box" failed in stepsEnded(): no copy.');
	});

	it("T-11: an error of testCaseFailed() does not hide the failure", async () => {
		const box = newBox({
			testCaseFailed: () => {
				throw new Error("no screen");
			},
		});

		const { testCases } = await run([box], { one: (test) => test.use(box).fail() });

		expect(textOf(testCases[0].error)).toMatch(/^stuck/);
		expect(codes(testCases[0].warnings)).toEqual(["WARN_MODULE_FAILED"]);
		expect(messages(testCases[0].warnings)).toContain("testCaseFailed(): no screen");
	});

	it("T-11: a component that did not start gets no call at all", async () => {
		const seen: string[] = [];
		const see = (name: string) => () => {
			seen.push(name);
		};
		const bad = defineComponent({
			kind: "Bad",
			name: "bad",
			start: (): number => {
				throw new Error("no start");
			},
			stop: see("stop"),
			testCase: { open: see("open"), close: see("close") },
			hooksReady: see("hooksReady"),
			stepsEnded: see("stepsEnded"),
			testCaseFailed: see("testCaseFailed"),
			steps: (make) => ({ go: () => make.action(see("go")), onLine: () => make.on(line) }),
		});
		const scenario = new TestScenario({ name: "s" });

		const { testCases } = await scenario.run(
			testCase("one", (test) => {
				test.use(bad).onLine();
				test.use(bad).go();
			}).after((test) => test.use(bad).go())
		);

		expect(seen).toEqual([]);
		expect(testCases[0].failure?.code).toBe("ERR_COMPONENT_START");
		expect(textOf(testCases[0].error)).toContain('Bad "bad" is not started');
	});

	it("T-11: after a cancel nobody is asked, and the part is closed", async () => {
		const log: string[] = [];
		const box = newBox({}, log);
		const session = new TestScenario({ name: "s", components: [box] }).session();
		await session.start();
		setTimeout(() => session.cancel(), 30);

		await session.runTestCase(
			testCase("one", (test) => {
				test.use(box).use();
				test.use(box).wait(200);
			})
		);
		await session.stop();

		expect(log).toEqual(["open", "abort", "close"]);
	});

	it("T-11: after a cancel in init() the same", async () => {
		const log: string[] = [];
		const box = newBox({}, log);
		const scenario = new TestScenario({ name: "s", components: [box] });
		scenario.init((test) => {
			test.use(box).use();
			test.use(box).wait(200);
		});
		const session = scenario.session();
		setTimeout(() => session.cancel(), 40);

		await session.start();
		await session.stop();

		expect(log.filter((entry) => /^(failed|ended)/.test(entry))).toEqual([]);
		expect(log.at(-1)).toBe("close");
	});
});

const hang = () => new Promise<void>(() => {});

describe("T-11: the limits of the end, and parts that open late", () => {
	it("T-11: all that is asked shares half of stopTimeout", async () => {
		const all = ["a", "b", "c"].map((name) => newBox({ stepsEnded: hang, testCaseFailed: hang }, [], name));
		const begun = performance.now();

		const { testCases } = await run(
			all,
			{
				one: (test) => {
					for (const box of all) test.use(box).use();
					test.use(all[0]).fail();
				},
			},
			{ stopTimeout: 400 }
		);

		expect(performance.now() - begun).toBeLessThan(600);
		expect(codes(testCases[0].warnings)).toEqual(Array(6).fill("WARN_MODULE_FAILED"));
		expect(times(messages(testCases[0].warnings), "no answer within")).toBe(6);
		expect(textOf(testCases[0].error)).toMatch(/^stuck/);
	});

	it("T-11: open() that hangs: nobody has its part, its signal ends, and a late part is closed", async () => {
		const log: string[] = [];
		const box = newBox(
			{
				open: async () => {
					await sleep(700);
					log.push("opened");
				},
			},
			log
		);
		const begun = performance.now();

		const { testCases } = await run([box], { one: (test) => test.use(box).use() }, { timeout: 100, stopTimeout: 200 });
		const ms = performance.now() - begun;
		await sleep(600);

		expect(testCases[0].failure?.code).toBe("ERR_TEST_TIMEOUT");
		expect(log).toContain("failed one no part");
		expect(log.indexOf("abort")).toBeGreaterThan(0);
		expect(log.slice(-2)).toEqual(["opened", "close"]);
		// One and a half stopTimeout after the limit of the test case
		expect(ms).toBeLessThan(700);
	});

	it.each([
		["stopped", 1, ["page of 1 by 1"]],
		["runs again in another scenario", 2, ["page of 1 by 1", "page of 2 by 2"]],
	])("T-11: a late part is closed with its own state when the component has %s", async (_, scenarios, expected) => {
		let starts = 0;
		const closed: string[] = [];
		const late = defineComponent({
			kind: "Late",
			name: "late",
			start: () => ({
				id: ++starts,
				release: (page: string) => {
					closed.push(page);
				},
			}),
			testCase: {
				open: async ({ state }) => {
					await sleep(300);
					return `page of ${state.id}`;
				},
				close: (page, state) => {
					state.release(`${page} by ${state.id}`);
				},
			},
			steps: (make) => ({
				use: () =>
					make.action(({ own }) => {
						own().catch(() => {});
					}),
			}),
		});

		for (let index = 0; index < scenarios; index++) {
			const scenario = new TestScenario({ name: "s", components: [late], stopTimeout: 100 });
			await scenario.run(testCase("one", (test) => test.use(late).use()));
		}
		await sleep(450);

		expect(closed).toEqual(expected);
	});
});

describe("T-11: what a module does while it closes", () => {
	function closing(body: (context: ModuleContext) => void) {
		let opened: ModuleContext | undefined;
		const box = newBox({
			open: async (context) => {
				opened = context;
			},
			close: () => {
				if (opened) body(opened);
			},
		});
		return run([box], { one: (test) => test.use(box).use() });
	}

	it("T-11: warn() is a warning of the test case", async () => {
		const result = await closing((context) => context.warn("box/SLOW", "slow"));

		expect(codes(result.testCases[0].warnings)).toEqual(["box/SLOW"]);
		expect(result.warnings).toEqual([]);
	});

	it("T-11: fail() breaks the test case, told once", async () => {
		const result = await closing((context) => context.fail(new Error("lost data")));

		expect(result.testCases[0].status).toBe("broken");
		expect(times(textOf(result.testCases[0].error), "lost data")).toBe(1);
		expect(result.warnings).toEqual([]);
	});

	it("T-11: an error of close() is ERR_COMPONENT_STOP", async () => {
		const result = await closing(() => {
			throw new Error("no close");
		});

		expect(result.testCases[0].failure?.code).toBe("ERR_COMPONENT_STOP");
	});
});

describe("T-11: what comes late", () => {
	const lateBy = (box: Box, ms: number) => (test: TestCaseBuilder) =>
		test.use(box).go(({ fail, warn }) => {
			setTimeout(() => {
				fail(new Error("too late"));
				warn("box/LATE", "later");
			}, ms);
		});

	it("T-11: fail() and warn() after the end are warnings of the run that name the test case", async () => {
		const box = newBox();

		const result = await run([box], { one: lateBy(box, 30), two: (test) => test.use(box).wait(80) });

		expect(result.testCases.map(({ status, warnings }) => [status, warnings.length])).toEqual([
			["passed", 0],
			["passed", 0],
		]);
		expect(codes(result.warnings).sort()).toEqual(["WARN_LATE_ERROR", "box/LATE"]);
		expect(times(messages(result.warnings), 'after the end of test case "one"')).toBe(2);
	});

	it("T-11: with failOnWarnings they fail the run", async () => {
		const box = newBox();

		const result = await run(
			[box],
			{ one: lateBy(box, 30), two: (test) => test.use(box).wait(80) },
			{ failOnWarnings: true }
		);

		expect(result.passed).toBe(false);
	});

	it("T-11: after the end of the scenario they are warnings of Node", async () => {
		const node = nodeWarnings();
		const box = newBox();

		await run([box], { one: lateBy(box, 60) });
		await sleep(130);

		expect(node).toHaveLength(2);
		expect(node.find((one) => one.startsWith("WARN_LATE_ERROR"))).toContain("too late");
		expect(node.find((one) => one.startsWith("box/LATE"))).toContain("later");
	});

	it("T-11: an error that comes twice after the end is one warning, without the value of a secret", async () => {
		const shut = Object.assign(new Error("refused at the end"), { pin: "4711" });
		const ending = defineComponent({
			kind: "Box",
			name: "ending",
			secrets: ["pin"],
			steps: (make) => ({
				go: () =>
					make.action(({ fail }) => {
						setTimeout(() => {
							fail(shut);
							fail(shut);
						}, 30);
					}),
				idle: () => make.action(() => sleep(60)),
			}),
		});
		const scenario = new TestScenario({ name: "s", components: [ending] });

		const result = await scenario.run([
			testCase("one", (test) => test.use(ending).go()),
			testCase("two", (test) => test.use(ending).idle()),
		]);

		expect(codes(result.warnings)).toEqual(["WARN_LATE_ERROR"]);
		expect(JSON.stringify(result.warnings)).not.toContain("4711");
	});

	it("T-11: own() after the end opens nothing and says so", async () => {
		const log: string[] = [];
		const box = newBox({}, log);

		const result = await run([box], {
			one: (test) =>
				test.use(box).go(({ own, fail }) => {
					setTimeout(() => {
						own().then(() => log.push("opened late"), fail);
					}, 30);
				}),
			two: (test) => test.use(box).wait(80),
		});

		expect(log).not.toContain("open");
		expect(log).not.toContain("opened late");
		expect(codes(result.warnings)).toEqual(["WARN_LATE_ERROR"]);
		expect(messages(result.warnings)).toContain('after the end of test case "one"');
	});

	it("T-11: a file that stepsEnded() attaches after its call is told", async () => {
		const file = { name: "Late", contentType: "text/plain", path: REAL };
		const box = defineComponent({
			kind: "Box",
			name: "box",
			steps: (make) => ({
				go: () => make.action(() => {}),
				wait: (ms: number) => make.action(() => sleep(ms)),
			}),
			stepsEnded: ({ attach, testCase: one }) => {
				if (one.name === "two") setTimeout(() => attach(file), 20);
			},
		});
		const scenario = new TestScenario({ name: "s", components: [box] });

		const result = await scenario.run([
			testCase("two", (test) => test.use(box).go()),
			testCase("three", (test) => test.use(box).wait(60)),
		]);

		const told = messages([...result.warnings, ...result.testCases[0].warnings]);
		expect(told).toContain(`failed in stepsEnded(): its file "Late" came after the end of this call: ${REAL}.`);
	});

	it("T-11: emit() after the end of the scenario passes, and the next scenario hears nothing of it", async () => {
		const late = event<string>("late");
		let context: ModuleContext | undefined;
		const mock = defineComponent({
			kind: "Mock",
			name: "mock",
			role: "server",
			start: (given) => {
				context = given;
			},
			steps: (make) => ({ go: () => make.action(() => {}) }),
		});
		const once = () =>
			new TestScenario({ name: "s", components: [mock] }).run(testCase("one", (test) => test.use(mock).go()));
		await once();

		const told = await context?.emit(late.of("x"), "after the end");
		const result = await once();

		expect(told).toMatchObject({ kind: "pass", isTaken: false });
		expect(result.warnings).toEqual([]);
	});

	it("T-11: fail() of start() breaks the test case that runs, and at the stop is a warning of the run", async () => {
		let context: ModuleContext | undefined;
		const box = newBox({
			start: (given) => {
				context = given;
			},
			stop: () => context?.fail(new Error("at stop")),
		});

		const result = await run([box], {
			one: (test) => test.use(box).go(() => context?.fail(new Error("the whole component"))),
			two: (test) => test.use(box).wait(1),
		});

		expect(result.testCases.map(({ status }) => status)).toEqual(["broken", "passed"]);
		expect(codes(result.warnings)).toEqual(["WARN_LATE_ERROR"]);
		expect(messages(result.warnings)).toContain("at stop");
		expect(context?.signal.aborted).toBe(true);
		expect(context?.testCase).toBeUndefined();
	});
});

describe("T-11: the part of init()", () => {
	async function parts(wishes: { stop?: boolean; fails?: boolean } = {}) {
		const log: string[] = [];
		let signal: AbortSignal | undefined;
		const box = newBox(
			{
				open: async (context) => {
					if (!context.testCase) signal = context.signal;
				},
			},
			log
		);
		const scenario = new TestScenario({ name: "s", components: [box], stopTimeout: 200 });
		scenario.init((test) => {
			const steps = test.use(box);
			steps.onLine().reply(() => "init");
			steps.use();
			if (wishes.fails) steps.fail();
		});
		if (wishes.stop) {
			scenario.stop((test) =>
				test.use(box).go(async ({ own }) => {
					log.push(`stop ${(await own()).id}`);
				})
			);
		}
		const result = await scenario.run(
			testCase("one", (test) =>
				test.use(box).go(async ({ emit }) => {
					const told = await emit(line, "x");
					log.push(`test ${told.kind} ${signal?.aborted}`);
				})
			)
		);
		return { log: log.filter((entry) => !/^(ended|failed)/.test(entry)), result };
	}

	it("T-11: it lives on with its signal and its hooks in the test cases, and is closed once", async () => {
		const { log, result } = await parts();

		expect(result.passed).toBe(true);
		expect(log).toEqual(["open", "test answer false", "abort", "close"]);
	});

	it("T-11: own() in stop() gives the same part", async () => {
		const { log } = await parts({ stop: true });

		expect(log).toEqual(["open", "test answer false", "stop init", "abort", "close"]);
	});

	it("T-11: it is closed also after an init() that fails", async () => {
		const { log, result } = await parts({ fails: true });

		expect(log).toEqual(["open", "abort", "close"]);
		expect(result.testCases[0].failure?.code).toBe("ERR_INIT_FAILED");
	});
});
