/**
 * Defaults and details of a run: limits, warnings, errors and their order.
 */

import { createServer } from "node:net";
import { type ComponentAddresses, DataSource, scenario, type TestStepStart, testCase, UsageError } from "testurio";
import { createError } from "testurio/internal";
import { afterEach, describe, expect, it, vi } from "vitest";
import { errorOf, expectCleanEnd } from "../helpers/clean-end";
import { Probe } from "../helpers/probe-component";
import { createFakeAdapter } from "../mocks/fakeDSAdapter";

const never = () => new Promise<never>(() => {});
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("limits", () => {
	it("T-SCN-07: no timeout and timeout: 0 mean no limit", async () => {
		const timers = vi.spyOn(globalThis, "setTimeout");
		for (const timeout of [undefined, 0]) {
			const probe = new Probe("probe");
			const result = await scenario({ name: "s", components: [probe], timeout, stopTimeout: 0 }).run(
				testCase("t", (test) => test.use(probe).run("work", () => wait(50)))
			);
			expect(result.passed, errorOf(result)).toBe(true);
		}
		expect(timers.mock.calls.map(([, ms]) => ms)).toEqual([50, 50]);
	});

	it("T-SCN-14: stopTimeout is 5000 ms, and its timer ends with the stop", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const quick = new Probe("quick");
		const stuck = new Probe("stuck", { onStop: never });

		await scenario({ name: "s", components: [quick] }).run();
		expect(vi.getTimerCount()).toBe(0);

		let isOver = false;
		const run = scenario({ name: "s", components: [stuck] }).run();
		run.finally(() => {
			isOver = true;
		});
		await vi.advanceTimersByTimeAsync(4999);
		expect(isOver).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect((await run).error).toBe('Probe "stuck" did not stop cleanly: no answer within 5000 ms.');
	});

	it("T-SCN-16: clears the hooks once for each component and test case", async () => {
		const probes = [new Probe("a"), new Probe("b")];
		const cleared: string[] = [];
		for (const probe of probes) {
			const clearHooks = probe.clearHooks.bind(probe);
			probe.clearHooks = (testCaseId?: string) => {
				if (testCaseId) cleared.push(`${probe.name} ${testCaseId}`);
				return clearHooks(testCaseId);
			};
		}
		const ok = testCase("ok", (test) => test.use(probes[0]).run("work"));
		const failing = testCase("fails", (test) => {
			test.use(probes[1]).run("work", () => Promise.reject(new Error("no")));
		});

		await scenario({ name: "s", components: probes }).run([ok, failing]);

		expect(cleared.sort()).toEqual(
			[ok, failing].flatMap(({ testCaseId }) => [`a ${testCaseId}`, `b ${testCaseId}`]).sort()
		);
	});
});

describe("warnings", () => {
	it("T-SCN-29: judge a hook of init() once for the whole run, and fail nothing by default", async () => {
		const probe = new Probe("probe");
		const run = scenario({ name: "s", components: [probe] }).init((test) => {
			test.use(probe).on("used");
			test.use(probe).on("unused");
		});

		const result = await run.run([
			testCase("without", (test) => test.use(probe).run("work")),
			testCase("with", (test) => test.use(probe).run("work", () => probe.receive("used"))),
		]);

		expect(result.passed).toBe(true);
		expect(result.testCases.flatMap(({ warnings }) => warnings)).toEqual([]);
		expect(result.warnings).toEqual([
			expect.objectContaining({
				code: "WARN_UNUSED_HOOK",
				message: expect.stringContaining('Probe "probe": on("unused") was never called.'),
			}),
		]);
	});
});

describe("errors outside of the steps", () => {
	it("T-SCN-33: follow the error of the step, each text once and in their order", async () => {
		const probe = new Probe("probe");

		const result = await scenario({ name: "s", components: [probe] }).run(
			testCase("t", (test) => {
				test.use(probe).run("work", () => {
					for (const text of ["refused", "too large", "refused"]) probe.report(new Error(text));
					throw new Error("no answer");
				});
			})
		);

		const [first, others] = errorOf(result).split("\nErrors outside of the steps:\n");
		expect(first).toMatch(/^no answer\n {2}At: test case "t", step 1\/1 run "work", Probe "probe", .*:\d+:\d+$/);
		expect(others).toBe("refused\ntoo large");
		expect(result.testCases[0].failure?.error).toEqual(
			expect.objectContaining({ message: errorOf(result).split("\nErr")[0] })
		);
	});
});

describe("failure", () => {
	it("T-RPT-18: tells status, code, class, step, component, values, place and the original error", async () => {
		const db = new DataSource("db", { adapter: createFakeAdapter() });
		const probe = new Probe("probe");
		const usage = new UsageError("wrong option", { code: "ERR_INVALID_OPTION" });
		const foreign = new RangeError("too far");
		const server = createServer();
		const port = await new Promise<number>((resolve) => {
			server.listen(0, "127.0.0.1", () => {
				const address = server.address();
				resolve(typeof address === "object" && address ? address.port : 0);
			});
		});
		const taken = new Probe("taken", {
			addresses: { listen: { host: "127.0.0.1", port } },
			onStart: () =>
				new Promise((_, reject) => {
					createServer().once("error", reject).listen(port, "127.0.0.1");
				}),
		});
		const steps: TestStepStart[] = [];

		const result = await scenario({ name: "s", components: [db, probe] })
			.addReporter({ name: "steps", onStepStart: (step) => void steps.push(step) })
			.run([
				testCase("assertion", (test) => {
					test.use(probe).run("work");
					test
						.use(db)
						.exec("read", async () => 1)
						.assert((value) => {
							expect(value).toBe(2);
							return true;
						});
				}),
				testCase("usage", (test) => {
					test.use(db).exec("write", () => Promise.reject(usage));
				}),
				testCase("transport", (test) => test.use(taken).run("work")),
				testCase("foreign", (test) => test.use(probe).run("work", () => Promise.reject(foreign))),
			]);
		await new Promise((resolve) => server.close(resolve));

		const failures = result.testCases.map(({ failure }) => failure);
		const sourceLocation = expect.stringMatching(/scenario-lifecycle\.test\.ts:\d+:\d+$/);
		expect(failures[0]).toMatchObject({
			status: "failed",
			label: "AssertionError",
			step: 2,
			component: "db",
			expected: 2,
			actual: 1,
			sourceLocation,
		});
		expect(failures[0]?.code).toBeUndefined();
		expect(failures[1]).toMatchObject({
			status: "broken",
			code: "ERR_INVALID_OPTION",
			label: "UsageError",
			step: 1,
			component: "db",
			sourceLocation,
		});
		expect(failures[1]?.error).toBe(usage);
		expect(failures[2]).toMatchObject({ status: "broken", code: "ERR_COMPONENT_START", label: "TransportError" });
		expect(errorOf(result, "transport")).toMatch(
			new RegExp(`^Probe "taken" could not start on 127\\.0\\.0\\.1:${port}: .*EADDRINUSE`)
		);
		expect(failures[3]).toMatchObject({ status: "broken", label: "RangeError", step: 1 });
		expect(failures[3]?.error).toBe(foreign);
		expect(failures[3]?.code).toBeUndefined();
		expect(steps).toHaveLength(4);
		expectCleanEnd(db, probe);
	});
});

describe("start errors of an adapter", () => {
	const startError = async (error: Error, addresses?: ComponentAddresses) => {
		const probe = new Probe("probe", { addresses, onStart: () => Promise.reject(error) });
		const result = await scenario({ name: "s", components: [probe] }).run(
			testCase("t", (test) => test.use(probe).run("work"))
		);
		return errorOf(result, "t");
	};
	const details = { address: "broker:9092", reason: "the login was refused" };

	it("keep the address and the reason of the adapter", async () => {
		const error = createError("ERR_COMPONENT_START", details, { cause: new Error("SASL 58") });

		expect(await startError(error)).toMatch(/^Probe "probe" could not start on broker:9092: the login was refused/);
	});

	it("prefer the address of the component", async () => {
		const error = createError("ERR_COMPONENT_START", details, { cause: new Error("SASL 58") });
		const message = await startError(error, { listen: { host: "127.0.0.1", port: 5000 } });

		expect(message).toMatch(/^Probe "probe" could not start on 127\.0\.0\.1:5000: the login was refused/);
	});

	it("keep the hint of the adapter", async () => {
		const error = createError("ERR_COMPONENT_START", { ...details, hint: "start the broker." });

		expect(await startError(error)).toContain("Fix: start the broker.");
	});

	it("show a wrong use of the adapter as it is", async () => {
		const cause = new UsageError("wrong option", { code: "ERR_INVALID_OPTION" });

		expect(await startError(createError("ERR_COMPONENT_START", details, { cause }))).toMatch(/^wrong option/);
	});
});
