/**
 * What the end of a test case costs, and what it does while something still runs.
 */

import { setTimeout as sleep } from "node:timers/promises";
import { TestScenario, testCase } from "testurio";
import { defineComponent, event } from "testurio/extend";
import { expect, it, vi } from "vitest";

const line = event<number>("line");

/** A test case whose hook is called in the last step, and still runs for `ms` after it */
function endsWhileRunning() {
	const box = defineComponent({
		kind: "Box",
		name: "box",
		steps: (make) => ({
			onLine: (ms: number, done = () => {}) => {
				make.on(line).assert(() => (ms === 0 ? true : sleep(ms, true).finally(done)));
			},
			wait: (ms: number) => make.action(() => sleep(ms)),
			line: () =>
				make.action(({ emit, fail }) => {
					emit(line, 1).catch(fail);
				}),
		}),
	});
	const scenario = new TestScenario({ name: "s", components: [box] });
	const caseOf = (ms: number) =>
		testCase("one", (test) => {
			test.use(box).onLine(ms);
			test.use(box).line();
		});
	return { scenario, caseOf, box };
}

it("a time limit is only created for what still runs when the last step has ended", async () => {
	const { scenario, caseOf } = endsWhileRunning();
	await scenario.run(caseOf(0));
	const any = vi.spyOn(AbortSignal, "any");
	const signalsOf = async (ms: number) => {
		any.mockClear();
		const { testCases } = await scenario.run(caseOf(ms));
		expect(testCases[0].status).toBe("passed");
		return any.mock.calls.length;
	};

	const [idle, running] = [await signalsOf(0), await signalsOf(40)];
	any.mockRestore();

	expect(running - idle).toBe(1);
});

it("a cancel that comes while a handler still runs ends the wait, and the test case is broken", async () => {
	const { scenario, caseOf } = endsWhileRunning();
	const session = scenario.session();
	await session.start();
	const running = session.runTestCase(caseOf(600));
	const begun = performance.now();
	await sleep(60);
	session.cancel();

	const result = await running;
	await session.stop();

	expect(result.status).toBe("broken");
	expect(performance.now() - begun).toBeLessThan(550);
});

it("after an earlier cancel the hooks of after() still get their time", async () => {
	const { scenario, box } = endsWhileRunning();
	const session = scenario.session();
	await session.start();
	let isCleanedUp = false;
	const running = session.runTestCase(
		testCase("one", (test) => {
			test.use(box).wait(600);
		}).after((test) => {
			test.use(box).onLine(150, () => {
				isCleanedUp = true;
			});
			test.use(box).line();
		})
	);
	await sleep(40);
	session.cancel();

	const result = await running;

	expect(isCleanedUp).toBe(true);
	expect(result.status).toBe("broken");
	await session.stop();
});

it("without a cancel the test case waits for the handler, but not for longer than a second", async () => {
	const { scenario, caseOf } = endsWhileRunning();

	const { testCases } = await scenario.run([caseOf(150), caseOf(5000)]);

	expect(testCases[0].duration).toBeGreaterThanOrEqual(145);
	expect(testCases.map(({ status }) => status)).toEqual(["passed", "passed"]);
	expect(testCases[1].duration).toBeGreaterThanOrEqual(950);
	expect(testCases[1].duration).toBeLessThan(2000);
});
