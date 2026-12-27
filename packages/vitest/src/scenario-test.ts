/**
 * scenarioTest(): test cases that are written as tests of Vitest.
 */

import { type TestCase, type TestCaseMetadata, TestScenario, type TestScenarioConfig, testCase } from "testurio";
import { checkBoolean, createError, toError } from "testurio/internal";
import { checkGroup, checkGroupOptions, checkNames, inOwnWords, optionsObject, returnedError } from "./checks";
import { blameCaller, callerOf, vitestError } from "./errors";
import { setFrames } from "./failure";
import { Flow } from "./flow";
import { openPosition, ScenarioSuite } from "./scenario-suite";
import type { DescribeOptions, StepDeclaration, SyncResult } from "./types";
import { currentPosition, currentTasks, type Mode, pathOf, type Suite } from "./vitest-api";

export interface ScenarioTestConfig extends Omit<TestScenarioConfig, "name"> {
	/** For reports and errors. Default: names of the describe() calls around it (`v1 > Users`), or that of the file */
	name?: string;
	/** Test cases and test.describe() blocks run at the same time. Default false */
	concurrent?: boolean;
	/** Steps that run once before all test cases, like scenario.init() */
	init?: StepDeclaration;
	/** Steps that run once after all test cases, like scenario.stop() */
	stop?: StepDeclaration;
}

export type TestFunction = (name: string, declare: StepDeclaration, metadata?: TestCaseMetadata) => TestCase;

export interface DescribeFunction {
	(name: string, declare: () => SyncResult): void;
	(name: string, options: DescribeOptions, declare: () => SyncResult): void;
}

export interface ScenarioTest extends TestFunction {
	/** Only this one runs, and others with `only` */
	readonly only: TestFunction;
	/** It does not run */
	readonly skip: TestFunction;
	/** Test cases that belong together. They run one after another, unless `concurrent` is set. */
	readonly describe: DescribeFunction & { readonly only: DescribeFunction; readonly skip: DescribeFunction };
}

const OPTIONS = Object.keys({
	name: true,
	description: true,
	components: true,
	timeout: true,
	stopTimeout: true,
	failOnWarnings: true,
	metadata: true,
	concurrent: true,
	init: true,
	stop: true,
} satisfies Record<keyof ScenarioTestConfig, true>);

const HINTS = {
	parallel: "use describe.concurrent() around the scenario.",
	stopOnFailure: "use test.describe(name, { stopOnFailure: true }, ...).",
};

/** Of a test.describe() */
interface Group {
	name: string;
	concurrent: boolean;
	flow?: Flow;
}

/** For all scenarios, because one may stand around another */
const groups = new WeakMap<Suite, Group>();

/** The test.describe() around the current call */
function currentGroup(): Group | undefined {
	const { suite } = currentPosition();
	return suite && groups.get(suite);
}

/**
 * A scenario whose test cases are tests of Vitest. Call it in the `describe()` that the scenario belongs to, or
 * directly in the file: its components start before the first of its tests and stop after the last one.
 *
 * @example
 * describe("Users", () => {
 *   const test = scenarioTest({ components: [backend, api] });
 *
 *   test("Get user", (t) => {
 *     t.use(api).request("getUser", { method: "GET", path: "/users/1" });
 *     t.use(api).onResponse("getUser").assert("is found", (response) => response.code === 200);
 *   });
 * });
 */
export function scenarioTest(config: ScenarioTestConfig): ScenarioTest {
	const suite = blameCaller(scenarioTest, () => createSuite(config, callerOf(scenarioTest)));
	const concurrent = config.concurrent === true;

	const addTest = (mode: Mode): TestFunction => {
		const add: TestFunction = (name, declare, metadata) => {
			const place = callerOf(add);
			const group = blameCaller(add, () => {
				const position = suite.checkPosition("test", name);
				const group = currentGroup();
				if (!group) suite.alignSuites(position.suite);
				return group;
			});
			const made = blameCaller(add, () => makeTestCase(name, declare, metadata));
			if (made.error) Error.captureStackTrace(made.error, add);
			suite.addTest({ ...made, mode, concurrent: group?.concurrent ?? concurrent, flow: group?.flow, place });
			return made.testCase;
		};
		return add;
	};

	const addDescribe = (mode: Mode): DescribeFunction => {
		const add = (name: string, ...rest: DescribeRest): void => {
			const { options, declare } = splitDescribe(rest);
			blameCaller(add, () => {
				const { suite: around } = suite.checkPosition("test.describe", name);
				const outer = currentGroup();
				if (outer) throw vitestError("ERR_NESTED_DESCRIBE", { name, outer: outer.name });
				checkGroup(name, declare);
				checkDescribeOptions(name, options);
				suite.alignSuites(around);
			});
			const place = callerOf(add);
			const flow = options.stopOnFailure ? new Flow(name) : undefined;
			suite.addGroup(name, mode, { keepsOrder: flow !== undefined }, () => {
				const { suite: own } = currentPosition();
				if (own) groups.set(own, { name, concurrent: options.concurrent === true, flow });
				const returned = declare?.();
				const nested = currentTasks().find(({ type }) => type !== "test");
				const error = nested
					? vitestError("ERR_NESTED_DESCRIBE", { name: nested.name, outer: name })
					: returnedError(name, returned);
				if (!error) return;
				setFrames(error, [place]);
				throw error;
			});
		};
		return add;
	};

	return Object.assign(addTest("run"), {
		only: addTest("only"),
		skip: addTest("skip"),
		describe: Object.assign(addDescribe("run"), { only: addDescribe("only"), skip: addDescribe("skip") }),
	});
}

function createSuite(config: ScenarioTestConfig, place: string | undefined): ScenarioSuite {
	const owner = "scenarioTest()";
	optionsObject(owner, config);
	const { suite, file } = openPosition("scenarioTest", config.name);
	checkNames(owner, config, OPTIONS, HINTS);
	const { init, stop, concurrent, name = pathOf(suite) || file.name, ...rest } = config;
	if (concurrent !== undefined) checkBoolean(owner, "concurrent", concurrent);
	const outer = currentGroup();
	if (outer) throw vitestError("ERR_SCENARIO_SUITE", { scenario: name, otherScenario: outer.name });

	const scenario = createScenario({ ...rest, name });
	if (init) scenario.init(init);
	if (stop) scenario.stop(stop);
	return new ScenarioSuite(scenario, { concurrent: concurrent === true, place });
}

function createScenario(config: TestScenarioConfig): TestScenario {
	try {
		return new TestScenario(config);
	} catch (error) {
		throw inOwnWords(error);
	}
}

type DescribeRest = [declare: () => SyncResult] | [options: DescribeOptions, declare: () => SyncResult];

function splitDescribe([first, second]: DescribeRest): { options: DescribeOptions; declare?: () => SyncResult } {
	return typeof first === "function" ? { options: {}, declare: first } : { options: first, declare: second };
}

function checkDescribeOptions(name: string, options: DescribeOptions): void {
	const owner = `test.describe("${name}")`;
	checkGroupOptions(owner, options);
	if (!options.concurrent || !options.stopOnFailure) return;
	throw createError("ERR_INVALID_OPTION", {
		owner,
		path: "stopOnFailure",
		expected: "test cases that run one after another",
		received: "concurrent: true",
		hint: "remove one of the two.",
	});
}

/** A wrong function or wrong metadata fails only this test. The test case that is returned can be used as any other. */
function makeTestCase(
	name: string,
	declare: StepDeclaration,
	metadata: TestCaseMetadata | undefined
): { testCase: TestCase; error?: Error } {
	try {
		return { testCase: testCase(name, declare, metadata) };
	} catch (error) {
		// Fails as well when the name is wrong: without one there is no test
		return { testCase: testCase(name, () => {}), error: toError(error) };
	}
}
