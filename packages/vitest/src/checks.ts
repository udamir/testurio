/**
 * Checks of what the user gives to scenarioTest(), test.describe() and scenarioTests(). Types say the same.
 */

import { types } from "node:util";
import { type TestCase, type TestScenario, UsageError } from "testurio";
import { checkBoolean, createError, describeValue, invalidOption, isObject, isSimilar } from "testurio/internal";

/** An unknown option is an error. `hints` are for those that somebody is likely to try. */
export function checkNames(
	owner: string,
	options: object,
	known: readonly string[],
	hints: Record<string, string> = {}
): void {
	for (const name of Object.keys(options)) {
		if (known.includes(name)) continue;
		const similar = known.find((option) => isSimilar(option, name));
		const hint = Object.hasOwn(hints, name) ? hints[name] : similar && `did you mean "${similar}"?`;
		throw createError("ERR_INVALID_OPTION", {
			owner,
			path: name,
			expected: `one of ${known.join(", ")}`,
			received: "an unknown option",
			hint,
		});
	}
}

export function optionsObject(owner: string, options: unknown): Record<string, unknown> {
	if (!isObject(options)) throw invalidOption(owner, "options", "an object", options);
	return options;
}

/** `concurrent` and `stopOnFailure` */
export function checkGroupOptions(owner: string, value: unknown): void {
	const options = optionsObject(owner, value);
	checkNames(owner, options, ["concurrent", "stopOnFailure"]);
	for (const name of ["concurrent", "stopOnFailure"]) {
		if (options[name] !== undefined) checkBoolean(owner, name, options[name]);
	}
}

export function invalidArgument(
	method: string,
	argument: string,
	expected: string,
	value: unknown,
	{ owner = "@testurio/vitest", hint }: { owner?: string; hint?: string } = {}
): UsageError {
	return createError("ERR_INVALID_ARGUMENT", {
		method,
		owner,
		argument,
		expected,
		received: describeValue(value),
		hint,
	});
}

/** The function of test.describe(), before it is called */
export function checkGroup(name: unknown, declare: unknown): void {
	const method = "test.describe";
	if (typeof name !== "string" || name.trim() === "") {
		throw invalidArgument(method, "name", "a text that is not empty", name);
	}
	if (typeof declare !== "function") {
		throw invalidArgument(method, "declare", "a function that calls test()", declare, { owner: `"${name}"` });
	}
	if (types.isAsyncFunction(declare)) throw createError("ERR_ASYNC_BUILDER", { method, name });
}

/** What is wrong with the value that the function of test.describe() has returned */
export function returnedError(name: string, returned: unknown): Error | undefined {
	if (!types.isPromise(returned)) return undefined;
	// Its own error would only hide this one
	returned.catch(() => {});
	return createError("ERR_ASYNC_BUILDER", { method: "test.describe", name });
}

/** Two errors of core name scenario() and run(), which the user of this package has not called */
export function inOwnWords(error: unknown): unknown {
	if (!(error instanceof UsageError)) return error;
	const { code, details } = error;
	if (code === "ERR_INVALID_OPTION" && details.owner === "scenario()") {
		return createError(code, { ...details, owner: "scenarioTest()" });
	}
	if (code !== "ERR_SCENARIO_RUNNING") return error;
	const hint =
		"do not run describe() blocks with the same scenario at the same time, or give each a scenario of its own.";
	return createError(code, { ...details, hint });
}

export function checkScenario(scenario: TestScenario): void {
	if (isObject(scenario) && typeof scenario.session === "function") return;
	const isOlder = isObject(scenario) && typeof scenario.run === "function";
	throw invalidArgument("scenarioTests", "scenario", "a scenario made by scenario()", scenario, {
		hint: isOlder ? "install testurio 0.10 or later." : undefined,
	});
}

export function checkTestCases(testCases: ReadonlyArray<TestCase | readonly TestCase[]>): void {
	const method = "scenarioTests";
	if (!Array.isArray(testCases)) throw invalidArgument(method, "testCases", "a list of test cases", testCases);
	const checkOne = (path: string, value: unknown) => {
		if (isObject(value) && typeof value.execute === "function") return;
		throw invalidArgument(method, path, "a test case made by testCase()", value);
	};
	for (const [index, item] of testCases.entries()) {
		const path = `testCases[${index}]`;
		if (!Array.isArray(item)) checkOne(path, item);
		else if (item.length === 0) throw invalidArgument(method, path, "a list with at least one test case", item);
		else for (const [position, value] of item.entries()) checkOne(`${path}[${position}]`, value);
	}
}
