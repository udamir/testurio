/**
 * track(): work that a step starts and that no step waits for. The test case waits for it at its end, a rejection is
 * told as by fail(), and `signal` ends what does not end by itself.
 */

import { setTimeout as sleep } from "node:timers/promises";
import {
	Client,
	HttpProtocol,
	type TestCaseBuilder,
	type TestCaseResult,
	TestScenario,
	type TestScenarioConfig,
	testCase,
} from "testurio";
import { defineComponent, event, type ModuleContext } from "testurio/extend";
import { describe, expect, it } from "vitest";
import { getFreePort } from "../helpers/free-port";
import { readable } from "../helpers/readable";
import { kitClient } from "../kit/client";

const AT_END = /failed in send\(\).*track\(\).*did not end with the test case/;
const afterStep = (step: string) =>
	`Job "job" failed in ${step}(): the work that it gave to track() did not end within 1000 ms after its step.`;

const line = event<string>("line");
type Work = (signal: AbortSignal) => Promise<unknown>;

/** Work that never ends by itself. When `signal` ends it, it rejects with the given error */
const untilSignal =
	(error?: unknown): Work =>
	(signal) =>
		new Promise((_, refuse) => {
			signal.addEventListener("abort", () => refuse(error ?? signal.reason));
		});
const never: Work = () => new Promise(() => {});
const refuse =
	(text: string, ms = 5): Work =>
	async () => {
		await sleep(ms);
		throw new Error(text);
	};

function newJob(start?: (context: ModuleContext) => void) {
	const signals: AbortSignal[] = [];
	const job = defineComponent({
		kind: "Job",
		name: "job",
		start: (context) => {
			start?.(context);
		},
		steps: (make) => ({
			send: (...works: Work[]) =>
				make.action(({ track, signal }) => {
					signals.push(signal);
					for (const work of works) track(work(signal));
				}),
			/** The step itself fails after it has started the works */
			failing: (...works: Work[]) =>
				make.action(async ({ track, signal }) => {
					for (const work of works) track(work(signal));
					await sleep(20);
					throw new Error("the step is stuck");
				}),
			both: () =>
				make.action(({ track, fail }) => {
					const error = new Error("refused by both ways");
					track(
						sleep(10).then(() => {
							throw error;
						})
					);
					setTimeout(() => fail(error), 5);
				}),
			poll: () => {
				let tries = 0;
				make
					.call("poll", ({ track }) => {
						const own = ++tries;
						track(
							sleep(5).then(() => {
								if (own === 1) throw new Error("the first one");
							})
						);
						return own;
					})
					.retry((value) => value < 3, { interval: 1 });
			},
			later: (work: Work, ms: number) =>
				make.action(({ track, signal }) => {
					setTimeout(() => track(work(signal)), ms);
				}),
			pause: (ms: number) => make.action(() => sleep(ms)),
			waitLine: () => make.wait(line),
		}),
	});
	return { job, signals };
}
type Job = ReturnType<typeof newJob>["job"];
const stepsOf = (test: TestCaseBuilder, job: Job) => test.use(job);
type Steps = ReturnType<typeof stepsOf>;

async function one(
	body: (steps: Steps) => void,
	config: Partial<TestScenarioConfig> = {},
	start?: (context: ModuleContext) => void
) {
	const { job, signals } = newJob(start);
	const scenario = new TestScenario({ name: "s", components: [job], ...config });
	const result = await scenario.run(testCase("one", (test) => body(stepsOf(test, job))));
	return { result: result.testCases[0], ofRun: result.warnings ?? [], signals };
}

const textOf = (error: unknown) => readable(error instanceof Error ? error.message : String(error ?? ""));
const messages = (warnings: ReadonlyArray<{ message: string }> = []) =>
	warnings.map(({ message }) => readable(message)).join("\n");
const times = (text: string, part: string) => text.split(part).length - 1;
const toldOf = (result: TestCaseResult) => `${textOf(result.error)}\n${messages(result.warnings)}`;

describe("T-31: track()", () => {
	it("T-31: the test case waits for the work, also for work that is long after its step", async () => {
		let isDone = false;

		const { result } = await one((job) =>
			job.send(async () => {
				await sleep(150);
				isDone = true;
			})
		);

		expect(result.status).toBe("passed");
		expect(isDone).toBe(true);
		expect(result.duration).toBeGreaterThanOrEqual(140);
		expect(result.warnings).toEqual([]);
	});

	it("T-31: a rejection after the last step breaks the test case, told once", async () => {
		const { result } = await one((job) => job.send(refuse("nobody listens there")));

		expect(result.status).toBe("broken");
		expect(textOf(result.error)).toContain('At: test case "one"');
		expect(times(toldOf(result), "nobody listens there")).toBe(1);
	});

	it("T-31: a rejection ends the waits of the component", async () => {
		const { result } = await one(
			(job) => {
				job.send(refuse("nobody listens there", 20));
				job.waitLine();
			},
			{ timeout: 3000 }
		);

		expect(result.duration).toBeLessThan(700);
		expect(textOf(result.error)).toContain("nobody listens there");
		expect(times(toldOf(result), "nobody listens there")).toBe(1);
	});

	it("T-31: an error that fail() has got as well is told once", async () => {
		const { result } = await one((job) => job.both());

		expect(result.status).toBe("broken");
		expect(times(toldOf(result), "refused by both ways")).toBe(1);
	});

	it("T-31: work without an end has one second, then a warning tells it and signal ends it", async () => {
		const { result, ofRun, signals } = await one((job) => job.send(never));

		expect(result.status).toBe("passed");
		expect(result.duration).toBeGreaterThan(900);
		expect(result.duration).toBeLessThan(1700);
		expect(signals[0].aborted).toBe(true);
		expect(result.warnings.map(({ code }) => code)).toEqual(["WARN_MODULE_FAILED"]);
		expect(messages(result.warnings)).toMatch(AT_END);
		expect(ofRun).toEqual([]);
	});

	it("T-31: with a time limit of the test case it has what is left of it, and the test does not fail", async () => {
		const { result } = await one((job) => job.send(never), { timeout: 300 });

		expect(result.status).toBe("passed");
		expect(result.duration).toBeLessThan(700);
		expect(messages(result.warnings)).toMatch(AT_END);
	});

	it("T-31: it is not waited for when the time of the test case is over", async () => {
		const { result } = await one(
			(job) => {
				job.send(never);
				job.pause(2000);
			},
			{ timeout: 150 }
		);

		expect(result.failure?.code).toBe("ERR_TEST_TIMEOUT");
		expect(result.duration).toBeLessThan(600);
	});

	it.each([
		["an own error", new Error("cut by the library")],
		["the reason of signal", undefined],
	])("T-31: what rejects with %s after signal has ended it is no failure", async (_, error) => {
		const { result, ofRun } = await one((job) => job.send(untilSignal(error)));

		expect(result.status).toBe("passed");
		expect(result.warnings.map(({ code }) => code)).toEqual(["WARN_MODULE_FAILED"]);
		expect(messages(result.warnings)).toMatch(AT_END);
		expect(ofRun).toEqual([]);
	});

	it("T-31: a failure before signal is one, and the error of what signal ends is not told in it", async () => {
		const { result } = await one((job) => {
			job.send(refuse("refused by the service"));
			job.send(untilSignal(new Error("cut by the library")));
		});

		expect(result.status).toBe("broken");
		expect(textOf(result.error)).toContain("refused by the service");
		expect(textOf(result.error)).not.toContain("cut by the library");
	});

	it("T-31: the work of a step that fails ends with it, and its reason is not told as an own error", async () => {
		const { result } = await one((job) => job.failing(untilSignal()));

		expect(textOf(result.error)).toContain("the step is stuck");
		expect(result.warnings).toEqual([]);
		expect(result.duration).toBeLessThan(600);
	});

	it("T-31: nor is an AbortError of the work that the failure has cut", async () => {
		const { result } = await one((job) => job.failing((signal) => sleep(5000, undefined, { signal })));

		expect(textOf(result.error)).toContain("the step is stuck");
		expect(toldOf(result)).not.toMatch(/abort/i);
		expect(result.warnings).toEqual([]);
	});

	it("T-31: in a step that fails, what has failed before it is told as well", async () => {
		const { result } = await one((job) => job.failing(refuse("refused before"), untilSignal()));

		expect(textOf(result.error)).toContain("the step is stuck");
		expect(toldOf(result)).toContain("refused before");
	});

	// N4 of verify-final.md
	it.each([
		["long after the step, and does not listen to signal", refuse("refused afterwards", 60)],
		["when signal ends it, with an error of the library", untilSignal(new Error("refused afterwards"))],
	])("T-31: work that fails %s, after its step has thrown, is a warning of the test case (N4)", async (_, work) => {
		const { result } = await one((job) => job.failing(work));

		expect(result.status).toBe("broken");
		expect(textOf(result.error)).toContain("the step is stuck");
		expect(textOf(result.error)).not.toContain("refused afterwards");
		expect(times(messages(result.warnings), "refused afterwards")).toBe(1);
	});

	// N6 of verify-final.md
	it("T-31: cancel() while the test case waits for the work gives broken (N6)", async () => {
		const { job, signals } = newJob();
		const session = new TestScenario({ name: "s", components: [job] }).session();
		await session.start();
		const running = session.runTestCase(testCase("cancelled", (test) => stepsOf(test, job).send(never)));
		await sleep(150);
		session.cancel();

		const result = await running;
		await session.stop();

		expect(result.status).toBe("broken");
		expect(result.duration).toBeLessThan(800);
		expect(signals[0].aborted).toBe(true);
	});

	it("T-31: in a call() that is repeated each work counts", async () => {
		const { result } = await one((job) => job.poll());

		expect(result.status).toBe("broken");
		expect(textOf(result.error)).toContain("the first one");
	});

	it("T-31: work that tracked work starts counts too", async () => {
		const { job } = newJob();
		const chain = defineComponent({
			kind: "Chain",
			name: "chain",
			steps: (make) => ({
				start: () =>
					make.action(({ track }) => {
						track(
							sleep(5).then(() => {
								track(refuse("the second work")(new AbortController().signal));
							})
						);
					}),
			}),
		});
		const scenario = new TestScenario({ name: "s", components: [job, chain] });

		const { testCases } = await scenario.run(testCase("one", (test) => test.use(chain).start()));

		expect(testCases[0].status).toBe("broken");
		expect(textOf(testCases[0].error)).toContain("the second work");
	});

	it("T-31: work that is given after the end of the test case, and rejects, is a warning of the run", async () => {
		const { job } = newJob();
		const scenario = new TestScenario({ name: "s", components: [job] });
		const first = testCase("one", (test) => stepsOf(test, job).later(refuse("refused much later"), 60));
		const second = testCase("two", (test) => stepsOf(test, job).pause(200));

		const result = await scenario.run([first, second]);

		expect(result.testCases.map(({ status }) => status)).toEqual(["passed", "passed"]);
		expect(messages(result.warnings)).toContain("refused much later");
		expect(messages(result.warnings)).toContain('after the end of test case "one"');
	});

	it("T-31: in start() nobody waits for it", async () => {
		const begun = performance.now();

		const { result, ofRun } = await one(
			() => {},
			{},
			({ track, signal }) => track(never(signal))
		);

		expect(result.status).toBe("passed");
		expect(performance.now() - begun).toBeLessThan(700);
		expect(ofRun).toEqual([]);
	});

	it("T-31: in start() a rejection breaks the test case that runs", async () => {
		const { result } = await one(
			(job) => job.pause(120),
			{},
			({ track }) => track(refuse("nobody listens there", 40)(new AbortController().signal))
		);

		expect(result.status).toBe("broken");
		expect(textOf(result.error)).toContain("nobody listens there");
	});
});

/** A scenario with steps of the component in init() or stop(), and one test case that does nothing */
async function around(phase: "init" | "stop", body: (steps: Steps) => void) {
	const { job, signals } = newJob();
	const scenario = new TestScenario({ name: "s", components: [job] });
	scenario[phase]((test) => body(stepsOf(test, job)));
	const begun = performance.now();
	const result = await scenario.run(testCase("one", (test) => void stepsOf(test, job)));
	return { result, signals, ms: performance.now() - begun };
}

describe.each(["init", "stop"] as const)("T-31: track() in a step of %s()", (phase) => {
	it("T-31: the step waits for the work", async () => {
		let isDone = false;

		const { result } = await around(phase, (job) =>
			job.send(async () => {
				await sleep(100);
				isDone = true;
			})
		);

		expect(result.passed).toBe(true);
		expect(isDone).toBe(true);
	});

	it("T-31: a rejection is the error of the step", async () => {
		const { result } = await around(phase, (job) => job.send(refuse("nobody listens there")));

		expect(result.passed).toBe(false);
		const error = textOf(phase === "init" ? result.testCases[0].error : result.error);
		expect(error).toContain("nobody listens there");
		expect(error).toMatch(/send\(\), Job "job"/);
	});

	it.each([
		["never ends", never],
		["rejects with an own error when signal ends it", untilSignal(new Error("cut by the library"))],
	])("T-31: work that %s has one second, then a warning of the run, and the run goes on", async (_, work) => {
		const { result, signals, ms } = await around(phase, (job) => job.send(work));

		expect(result.passed).toBe(true);
		expect(ms).toBeGreaterThan(900);
		expect(ms).toBeLessThan(3000);
		expect(messages(result.warnings)).toBe(afterStep("send"));
		expect(signals[0].aborted).toBe(true);
	});

	it("T-31: a rejection that comes after this second is no failure", async () => {
		const { result } = await around(phase, (job) => job.send(refuse("too late", 1100)));

		expect(result.passed).toBe(true);
		expect(messages(result.warnings)).toContain(afterStep("send"));
	});

	it("T-31: work that tracked work has started counts too", async () => {
		const { job } = newJob();
		const chain = defineComponent({
			kind: "Chain",
			name: "chain",
			steps: (make) => ({
				start: () =>
					make.action(({ track }) => {
						track(
							sleep(5).then(() => {
								track(refuse("the second work")(new AbortController().signal));
							})
						);
					}),
			}),
		});
		const scenario = new TestScenario({ name: "s", components: [job, chain] });
		scenario[phase]((test) => test.use(chain).start());

		const result = await scenario.run(testCase("one", (test) => void stepsOf(test, job)));

		expect(result.passed).toBe(false);
		expect(textOf(phase === "init" ? result.testCases[0].error : result.error)).toContain("the second work");
	});
});

interface Api {
	get: { request: { method: "GET"; path: "/get" }; response: { code: 200; body: unknown } };
}

describe("T-31: a request without onResponse() that fails", () => {
	it.each(["native", "rebuilt"] as const)("T-31: breaks the test case, %s Client", async (kind) => {
		const options = {
			protocol: new HttpProtocol<Api>(),
			targetAddress: { host: "127.0.0.1", port: await getFreePort() },
		};
		const client = kind === "native" ? new Client("api", options) : kitClient("api", options);
		const scenario = new TestScenario({ name: "s", components: [client] });

		const { testCases } = await scenario.run(
			testCase("one", (test) => {
				const api = client instanceof Client ? test.use(client) : test.use(client);
				api.request("get", { method: "GET", path: "/get" });
			})
		);

		expect(testCases[0].status).not.toBe("passed");
		expect(testCases[0].duration).toBeLessThan(700);
	});
});
