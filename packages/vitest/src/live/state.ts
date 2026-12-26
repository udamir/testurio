/**
 * What runs at the moment. It knows neither Vitest nor a terminal.
 */

import type { StepMessage } from "../messages";
import type { Named } from "./names";
import { type StepStatus, stepText } from "./step-line";

export interface StepLine {
	/** Description, or type, message and component */
	text: string;
	status: StepStatus | "running";
	since: number;
	duration?: number;
}

export interface RunningTest extends Named {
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

export interface Progress {
	done: number;
	total: number;
	/** Of those that are done */
	failed: number;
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
	/** Ids of the collected tests that have not ended. The same test may be told more than once */
	private readonly waiting = new Set<string>();
	private readonly done = new Set<string>();
	private failed = 0;

	/** Of the tests that this run has collected and does not leave out */
	get progress(): Progress {
		return { done: this.done.size, total: this.done.size + this.waiting.size, failed: this.failed };
	}

	testCollected(id: string): void {
		if (!this.done.has(id)) this.waiting.add(id);
	}

	testStarted(id: string, { repeats = false, ...test }: Named & { repeats?: boolean }, now: number): void {
		this.tests.set(id, { ...test, repeats, since: now, attempt: 1, steps: new Map() });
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

	/** @param state - Its result. Missing when it has none */
	testEnded(id: string, state?: "passed" | "failed" | "skipped"): void {
		this.tests.delete(id);
		if (!state || !this.waiting.delete(id)) return;
		this.done.add(id);
		if (state === "failed") this.failed++;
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
