/**
 * What runs at the moment. It knows neither Vitest nor a terminal.
 */

import type { StepMessage } from "../messages";
import { type StepStatus, stepText } from "./step-line";

export interface StepLine {
	/** Description, or type, message and component */
	text: string;
	status: StepStatus | "running";
	since: number;
	duration?: number;
}

export interface RunningTest {
	/** "Orders > Pay an order" */
	title: string;
	since: number;
	/** Number of the try that runs, from 1 */
	attempt: number;
	/** The tries come from `repeats`, not from `retry` */
	repeats: boolean;
	/** By step number, of the current try */
	steps: Map<number, StepLine>;
}

/** Start or stop of the components of a scenario */
export interface RunningHook {
	title: string;
	/** "starting components" */
	action: string;
	since: number;
}

/**
 * For one run of Vitest. A test has the same id in every run and in every try. So a new run gets a new object, and a
 * new try clears the steps: the main process does not know the start time of a try.
 */
export class LiveState {
	/** By the id of the test */
	readonly tests = new Map<string, RunningTest>();
	/** By the id of the describe() or file */
	readonly hooks = new Map<string, RunningHook>();
	/** Test files that load, by their id */
	readonly files = new Map<string, string>();

	testStarted(id: string, { title, repeats = false }: { title: string; repeats?: boolean }, now: number): void {
		this.tests.set(id, { title, repeats, since: now, attempt: 1, steps: new Map() });
	}

	/** A test that has ended, and an earlier try, change nothing */
	stepsChanged(id: string, attempt: number, steps: readonly StepMessage[]): void {
		const test = this.tests.get(id);
		if (!test || attempt < test.attempt) return;
		if (attempt > test.attempt) {
			test.attempt = attempt;
			test.steps.clear();
		}
		for (const step of steps) {
			const { stepNumber, status = "running", startTime, duration } = step;
			// The start of the test arrives later than it happens
			test.since = Math.min(test.since, startTime);
			// Messages may overtake each other
			if (status === "running" && test.steps.has(stepNumber)) continue;
			test.steps.set(stepNumber, { text: stepText(step), status, since: startTime, duration });
		}
	}

	testEnded(id: string): void {
		this.tests.delete(id);
	}

	hookStarted(id: string, hook: Omit<RunningHook, "since">, now: number): void {
		this.hooks.set(id, { ...hook, since: now });
	}

	hookEnded(id: string): void {
		this.hooks.delete(id);
	}

	fileQueued(id: string, name: string): void {
		this.files.set(id, name);
	}

	fileLoaded(id: string): void {
		this.files.delete(id);
	}
}
