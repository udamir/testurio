/**
 * What the live view knows about the tests that run.
 */

import { describe, expect, it } from "vitest";
import { LiveState } from "../../packages/vitest/src/live/state";
import type { StepMessage } from "../../packages/vitest/src/messages";

const step = (stepNumber: number, status?: StepMessage["status"], description = `Step ${stepNumber}`): StepMessage => ({
	stepNumber,
	type: "waitEvent",
	description,
	startTime: 1000 + stepNumber,
	status,
	duration: status && 5,
});

/** Number and status of the steps of a test */
const stepsOf = (state: LiveState, id: string) =>
	[...(state.tests.get(id)?.steps ?? [])].map(([number, { status }]) => `${number} ${status}`);

describe("LiveState", () => {
	const start = (...ids: string[]) => {
		const state = new LiveState();
		for (const id of ids) state.testStarted(id, { title: "Orders > Pay" }, 2000);
		return state;
	};

	it("T-107: steps of two tests with equal names stay apart", () => {
		const state = start("a", "b");
		state.stepsChanged("a", 1, [step(1)]);
		state.stepsChanged("b", 1, [step(1, "passed"), step(2)]);
		state.stepsChanged("a", 1, [step(1, "failed")]);

		expect(stepsOf(state, "a")).toEqual(["1 failed"]);
		expect(stepsOf(state, "b")).toEqual(["1 passed", "2 running"]);
	});

	it("T-107: the end of a step without its start, and a start that arrives after the end", () => {
		const state = start("a");
		state.stepsChanged("a", 1, [step(1, "passed")]);
		state.stepsChanged("a", 1, [step(1)]);
		expect(stepsOf(state, "a")).toEqual(["1 passed"]);
		expect(state.tests.get("a")?.steps.get(1)).toEqual({ text: "Step 1", status: "passed", since: 1001, duration: 5 });
	});

	it("T-107: a message after the end of the test changes nothing", () => {
		const state = start("a");
		state.testEnded("a");
		state.stepsChanged("a", 1, [step(1)]);
		expect(state.tests.size).toBe(0);
	});

	it("T-107: a later try clears the steps, an earlier one changes nothing", () => {
		const state = start("a");
		state.stepsChanged("a", 1, [step(1, "passed"), step(2, "failed")]);
		state.stepsChanged("a", 2, [step(1)]);
		state.stepsChanged("a", 1, [step(3, "passed")]);

		expect(state.tests.get("a")?.attempt).toBe(2);
		expect(stepsOf(state, "a")).toEqual(["1 running"]);
	});

	it("takes the time of the first step when the start of the test has arrived later", () => {
		const state = start("a");
		state.stepsChanged("a", 1, [step(1)]);
		expect(state.tests.get("a")?.since).toBe(1001);
	});

	it("names a step like the errors: its description, or type, message and component", () => {
		const state = start("a");
		const named = { ...step(1, undefined, "waitEvent"), messageType: "paid", componentName: "events" };
		state.stepsChanged("a", 1, [named, step(2, undefined, "Order is paid")]);
		expect([...(state.tests.get("a")?.steps.values() ?? [])].map(({ text }) => text)).toEqual([
			'waitEvent "paid" on "events"',
			"Order is paid",
		]);
	});

	describe("T-127: progress", () => {
		const collected = (...ids: string[]) => {
			const state = new LiveState();
			for (const id of ids) state.testCollected(id);
			return state;
		};

		it("counts what has a result, whatever it is", () => {
			const state = collected("a", "b", "c", "d");
			expect(state.progress).toEqual({ done: 0, total: 4, failed: 0 });
			state.testStarted("a", { title: "a" }, 1);
			expect(state.progress.done).toBe(0);
			state.testEnded("a", "passed");
			state.testEnded("b", "failed");
			// By its own code or by a flow
			state.testEnded("c", "skipped");
			expect(state.progress).toEqual({ done: 3, total: 4, failed: 1 });
		});

		it("each test once: tries, a second result after Ctrl+C, a file that is collected again", () => {
			const state = collected("a", "b", "a");
			state.stepsChanged("a", 2, [step(1)]);
			state.testEnded("a", "failed");
			state.testEnded("a", "failed");
			state.testCollected("a");
			expect(state.progress).toEqual({ done: 1, total: 2, failed: 1 });
		});

		it("never more than the total: tests that were left out have results too", () => {
			const state = collected("a");
			state.testEnded("skipped", "skipped");
			state.testEnded("a", "passed");
			expect(state.progress).toEqual({ done: 1, total: 1, failed: 0 });
		});

		it("a test without a result is not done", () => {
			const state = collected("a");
			state.testStarted("a", { title: "a" }, 1);
			state.testEnded("a");
			expect(state.tests.size).toBe(0);
			expect(state.progress).toEqual({ done: 0, total: 1, failed: 0 });
		});
	});

	it("keeps hooks and files by their id", () => {
		const state = new LiveState();
		const action = "starting components";
		state.hookStarted("s", { title: "Users", action }, 5);
		state.fileQueued("f", { title: "tests/a.test.ts" });
		expect([...state.hooks.values(), ...state.files.values()]).toEqual([
			{ title: "Users", action, since: 5 },
			{ title: "tests/a.test.ts" },
		]);
		state.hookEnded("s");
		state.fileLoaded("f");
		expect(state.hooks.size + state.files.size).toBe(0);
	});
});
