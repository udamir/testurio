/**
 * A component of testurio/extend with the lifetime of the run: one start, resume() for each further scenario, a part
 * of init() for each scenario, and no hook of a scenario in the next one.
 */

import { setTimeout as sleep } from "node:timers/promises";
import { type Lifetime, stopKept, type TestCaseBuilder, TestScenario, testCase } from "testurio";
import { defineComponent, event } from "testurio/extend";
import { afterEach, describe, expect, it } from "vitest";

const said = event<string, string>("said");

function newKept(log: string[], lifetime: Lifetime) {
	return defineComponent({
		kind: "Kept",
		name: "kept",
		lifetime,
		start: () => {
			log.push("start");
		},
		resume: () => {
			log.push("resume");
		},
		stop: () => {
			log.push("stop");
		},
		testCase: {
			open: ({ testCase: one }) => {
				log.push(`open ${one?.name ?? "init"}`);
				return one?.name ?? "init";
			},
			close: (own) => {
				log.push(`close ${own}`);
			},
		},
		steps: (make) => ({
			use: () =>
				make.action(async ({ own }) => {
					await own();
				}),
			onSaid: () => make.on(said, { methods: ({ answer }) => ({ reply: answer }) }),
			say: (seen: string[]) =>
				make.action(async ({ emit }) => {
					const told = await emit(said, "hello");
					seen.push(told.kind === "answer" ? told.answer : told.kind);
				}),
			wait: (ms: number) => make.action(() => sleep(ms)),
		}),
	});
}
type Kept = ReturnType<typeof newKept>;

afterEach(async () => {
	await stopKept();
});

const scenarioOf = (kept: Kept, init: (test: TestCaseBuilder) => void) =>
	new TestScenario({ name: "s", components: [kept] }).init(init);
const EACH = ["open init", "open one", "close one", "close init"];

describe("T-19: a kept component", () => {
	it("T-19: two scenarios: one start, resume() once, one part of init() each, stopped with the run", async () => {
		const log: string[] = [];
		const kept = newKept(log, "run");
		const once = () =>
			scenarioOf(kept, (test) => test.use(kept).use()).run(testCase("one", (test) => test.use(kept).use()));

		const first = await once();
		const second = await once();
		await stopKept();

		expect([first.passed, second.passed]).toEqual([true, true]);
		expect(log).toEqual(["start", ...EACH, "resume", ...EACH, "stop"]);
	});

	it("T-19: the hook of init() of the first scenario does not run in the second", async () => {
		const kept = newKept([], "run");
		const seen: string[] = [];
		const one = testCase("one", (test) => test.use(kept).say(seen));

		await scenarioOf(
			kept,
			(test) =>
				void test
					.use(kept)
					.onSaid()
					.reply(() => "of the first")
		).run(one);
		const second = await new TestScenario({ name: "t", components: [kept] }).run(one);

		expect(seen).toEqual(["of the first", "pass"]);
		expect(second.warnings).toEqual([]);
	});

	it("T-19: a cancel in the middle, and the next scenario gets it as it is", async () => {
		const log: string[] = [];
		const kept = newKept(log, "run");
		const session = new TestScenario({ name: "s", components: [kept] }).session();
		await session.start();
		setTimeout(() => session.cancel(), 30);
		await session.runTestCase(
			testCase("one", (test) => {
				test.use(kept).use();
				test.use(kept).wait(200);
			})
		);
		await session.stop();

		const next = await new TestScenario({ name: "t", components: [kept] }).run(
			testCase("one", (test) => test.use(kept).use())
		);
		await stopKept();

		expect(next.passed).toBe(true);
		expect(log).toEqual(["start", "open one", "close one", "resume", "open one", "close one", "stop"]);
	});

	it("T-19: after stopKept() the next scenario starts it again", async () => {
		const log: string[] = [];
		const kept = newKept(log, "run");
		const once = () =>
			new TestScenario({ name: "s", components: [kept] }).run(testCase("one", (test) => test.use(kept).use()));

		await once();
		await stopKept();
		await once();

		expect(log.filter((entry) => /^(start|resume|stop)$/.test(entry))).toEqual(["start", "stop", "start"]);
	});
});
