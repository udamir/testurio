/**
 * A scenario that a runner drives with its own loop: start once, run test cases, stop once.
 */

import type { Component } from "../components/base/base.types";
import { createError } from "../errors/create-error";
import type { TestCaseResult, TestResult } from "./execution.types";
import type { ScenarioRun, SessionRunOptions } from "./scenario-run";
import type { TestCase } from "./test-case";

/** @internal */
export interface ScenarioSession {
	readonly name: string;
	/** Starts the components and runs init(). Returns the error that keeps the test cases from running */
	start(): Promise<Error | undefined>;
	/** Rejects only when the session is not started. After a failed start the result is broken */
	runTestCase(testCase: TestCase, options?: SessionRunOptions): Promise<TestCaseResult>;
	/**
	 * Aborts the test cases that run. What cleans up, and a start that still runs, gets no more time than the
	 * shorter of `timeout` and `stopTimeout`. stop() is still needed
	 */
	cancel(reason?: Error): void;
	/** Runs stop() and stops the components, after a cancel of what still runs. A second call returns the same result */
	stop(): Promise<TestResult>;
}

/** @internal */
export interface SessionOptions {
	/** Wins over the scenario */
	timeout?: number;
	/** Used when the scenario has none */
	defaultTimeout?: number;
	/** true switches it on, whatever the scenario says */
	failOnWarnings?: boolean;
	/** Called before a component with lifetime "run" starts, not when it runs already. The returned error fails the start */
	checkKept?: (component: Component) => Error | undefined;
	/** Called for each error outside of the test cases, in their order: start, init(), stop() and the stop of components */
	onError?: (error: Error) => void;
}

/** @param release - Called once, when the scenario may run again */
export function createSession(name: string, run: ScenarioRun, release: () => void): ScenarioSession {
	const running = new Set<Promise<TestCaseResult>>();
	let state: "created" | "starting" | "started" | "stopped" = "created";
	let starting: Promise<Error | undefined> | undefined;
	let stopping: Promise<TestResult> | undefined;

	const refuse = (method: string) =>
		createError("ERR_NOT_STARTED", {
			componentType: "Scenario",
			component: name,
			state,
			method,
			needed: "a running session",
			hint: state === "stopped" ? "make a new one with session()." : "await start() before it.",
		});

	const open = async () => {
		state = "starting";
		const error = await run.open();
		if (state === "starting") state = "started";
		return error;
	};

	const close = async () => {
		state = "stopped";
		try {
			if (!starting) return run.closeUnopened();
			await starting;
			if (running.size > 0) {
				run.cancel(new Error("The test case was still running when its scenario was stopped."));
			}
			await Promise.all(running);
			return await run.close();
		} finally {
			release();
		}
	};

	return {
		name,
		start: async () => {
			if (stopping) throw refuse("start");
			starting ??= open();
			return starting;
		},
		runTestCase: async (testCase, options) => {
			if (state !== "started") throw refuse("runTestCase");
			const result = run.runOne(testCase, options);
			running.add(result);
			return result.finally(() => running.delete(result));
		},
		cancel: (reason) => run.cancel(reason),
		stop: () => {
			stopping ??= close();
			return stopping;
		},
	};
}
