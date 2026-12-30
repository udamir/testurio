/**
 * TestScenario Class
 *
 * Components, common steps and reporters of test cases, and the way to run them.
 */

import { createError } from "../errors/create-error";
import type { GivenComponent } from "../extend/types";
import type { TestReporter } from "../recording";
import { ConsoleReporter } from "../recording";
import { generateId } from "../utils";
import { checkConfig, checkDeclaration, checkReporter, checkTestCases, type StepDeclaration } from "./argument-checks";
import type { TestResult } from "./execution.types";
import { currentPlace } from "./run-context";
import { ScenarioRun } from "./scenario-run";
import { createSession, type ScenarioSession, type SessionOptions } from "./scenario-session";
import type { TestCase } from "./test-case";

/**
 * Test scenario configuration
 */
export interface TestScenarioConfig {
	name: string;
	description?: string;
	/** Components for all test cases. use() starts further ones for a single test case. */
	components?: GivenComponent[];
	/** Limit for one test case (ms); also for the steps of init() and of stop(). undefined or 0: no limit */
	timeout?: number;
	/** Limit for the stop of one component (ms), 0: no limit. Default 5000 */
	stopTimeout?: number;
	/** A warning fails its test case or the run. Default false */
	failOnWarnings?: boolean;
	metadata?: Record<string, unknown>;
}

/**
 * TestScenario - orchestrates test execution
 */
export class TestScenario {
	private readonly id = generateId("scenario_");
	private readonly config: TestScenarioConfig;
	private readonly initHandlers: StepDeclaration[] = [];
	private readonly stopHandlers: StepDeclaration[] = [];
	private readonly reporters: TestReporter[] = [];
	private isRunning = false;

	constructor(config: TestScenarioConfig) {
		checkConfig(config);
		this.config = config;
	}

	/**
	 * Define steps that run once before all test cases. Its hooks work for every test case.
	 * If one of the steps fails, no test case runs. Each call adds one function.
	 */
	init(handler: StepDeclaration): this {
		checkDeclaration({ method: "init", owner: this.owner }, this.config.name, handler);
		this.initHandlers.push(handler);
		return this;
	}

	/**
	 * Define steps that run once after all test cases, before the components stop. All of them run, also
	 * when one fails. Each call adds one function.
	 */
	stop(handler: StepDeclaration): this {
		checkDeclaration({ method: "stop", owner: this.owner }, this.config.name, handler);
		this.stopHandlers.push(handler);
		return this;
	}

	/**
	 * Add a reporter
	 */
	addReporter(reporter: TestReporter): this {
		checkReporter({ method: "addReporter", owner: this.owner }, reporter);
		this.reporters.push(reporter);
		return this;
	}

	/**
	 * Use console reporter
	 */
	useConsoleReporter(options?: { verbose?: boolean }): this {
		return this.addReporter(new ConsoleReporter(options));
	}

	/**
	 * Run test cases
	 *
	 * Execution modes:
	 * - Single TestCase: runs alone
	 * - Array of TestCase[]: runs sequentially within the array
	 * - Multiple args: runs in parallel across args
	 *
	 * Example:
	 *   run(test1, test2, test3)           // all 3 run in parallel
	 *   run([test1, test2], test3)         // test1 & test2 sequential, test3 in parallel with them
	 *   run([test1, test2], [test3, test4]) // two sequential groups running in parallel
	 *
	 * What goes wrong in a test case, a step or a component is in the result. It rejects only when it
	 * is called wrongly: with something that is no test case, or while the scenario is running.
	 */
	async run(...testCases: (TestCase | TestCase[])[]): Promise<TestResult> {
		checkTestCases(this.config.name, testCases);
		const run = this.begin(this.config);
		try {
			return await run.run(testCases.map((group) => (Array.isArray(group) ? [...group] : [group])));
		} finally {
			this.isRunning = false;
		}
	}

	/**
	 * Start the scenario for a runner that runs the test cases itself. It counts as running until stop() has ended.
	 * @internal
	 */
	session({ timeout, defaultTimeout, failOnWarnings, ...observers }: SessionOptions = {}): ScenarioSession {
		const { config } = this;
		const run = this.begin(
			{
				...config,
				timeout: timeout ?? config.timeout ?? defaultTimeout,
				failOnWarnings: failOnWarnings || config.failOnWarnings,
			},
			observers
		);
		return createSession(config.name, run, () => {
			this.isRunning = false;
		});
	}

	/** Marks the scenario as running */
	private begin(config: TestScenarioConfig, observers?: Pick<SessionOptions, "checkKept" | "onError">): ScenarioRun {
		if (this.isRunning) {
			const place = currentPlace(this);
			const nested = place && ` and run() was called from inside its ${place}`;
			throw createError("ERR_SCENARIO_RUNNING", { scenario: config.name, nested });
		}
		const run = new ScenarioRun({
			scenario: this,
			id: this.id,
			config,
			init: [...this.initHandlers],
			stop: [...this.stopHandlers],
			reporters: [...this.reporters],
			...observers,
		});
		this.isRunning = true;
		return run;
	}

	/** @internal */
	get name(): string {
		return this.config.name;
	}

	private get owner(): string {
		return `scenario "${this.config.name}"`;
	}
}

/**
 * Factory function for creating test scenarios
 */
export function scenario(config: TestScenarioConfig): TestScenario {
	return new TestScenario(config);
}
