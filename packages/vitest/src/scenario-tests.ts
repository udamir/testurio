/**
 * scenarioTests(): test cases that were made with testCase().
 */

import type { TestCase, TestScenario } from "testurio";
import { createError, placeOf } from "testurio/internal";
import { checkGroupOptions, checkScenario, checkTestCases } from "./checks";
import { blameCaller, callerOf } from "./errors";
import { Flow } from "./flow";
import { openPosition, ScenarioSuite } from "./scenario-suite";
import { locate } from "./vitest-api";

/** Test cases, and lists of test cases that run one after another */
export type TestCaseList = ReadonlyArray<TestCase | readonly TestCase[]>;

export interface ScenarioTestsOptions {
	/** Test cases and lists run at the same time. Default false */
	concurrent?: boolean;
	/** In a list a failed test case skips the later ones. Needs lists: `[[a, b], [c]]`. Default false */
	stopOnFailure?: boolean;
}

/** `stopOnFailure` has no meaning without lists. A type beside the options, so that it also holds for a variable. */
type ForList<List extends TestCaseList> =
	Extract<List[number], readonly TestCase[]> extends never ? { stopOnFailure?: false } : unknown;

/**
 * Runs test cases as tests of Vitest, in the `describe()` or file where it is called.
 *
 * @example
 * describe("Users", () => {
 *   scenarioTests(users, [getUser, createUser]);
 *   // scenarioTests(users, [[logIn, order, pay], search], { stopOnFailure: true });
 * });
 */
export function scenarioTests<const List extends TestCaseList>(
	scenario: TestScenario,
	testCases: List,
	options?: ScenarioTestsOptions & ForList<NoInfer<List>>
): void {
	const { concurrent = false, stopOnFailure = false }: ScenarioTestsOptions = options ?? {};
	const suite = blameCaller(scenarioTests, () => {
		checkScenario(scenario);
		openPosition("scenarioTests", scenario.name);
		checkTestCases(testCases);
		checkOptions(testCases, options === undefined ? {} : options);
		return new ScenarioSuite(scenario, { concurrent, place: callerOf(scenarioTests) });
	});
	const add = (testCase: TestCase, group: { concurrent: boolean; flow?: Flow }) => {
		const from = placeOf(testCase);
		const place = from && `    at ${from.file}:${from.line}:${from.column}`;
		const task = suite.addTest({ testCase, mode: "run", place, ...group });
		locate(task, from);
	};
	for (const item of testCases) {
		if (!isList(item)) {
			add(item, { concurrent });
			continue;
		}
		const name = item.map((testCase) => testCase.name).join(" -> ");
		const flow = stopOnFailure ? new Flow(name) : undefined;
		suite.addGroup(name, "run", { keepsOrder: true }, () => {
			for (const testCase of item) add(testCase, { concurrent: false, flow });
		});
	}
}

function isList(item: TestCaseList[number]): item is readonly TestCase[] {
	return Array.isArray(item);
}

function checkOptions(testCases: TestCaseList, options: ScenarioTestsOptions): void {
	const owner = "scenarioTests()";
	checkGroupOptions(owner, options);
	if (!options.stopOnFailure || testCases.some(isList)) return;
	throw createError("ERR_INVALID_OPTION", {
		owner,
		path: "stopOnFailure",
		expected: "lists of test cases",
		received: "single test cases",
		hint: "put the test cases that belong together in a list of their own: [[a, b]].",
	});
}
