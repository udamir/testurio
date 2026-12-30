/**
 * Checks of what the user gives to scenario(), testCase() and their methods.
 */

import { types } from "node:util";
import type { Component } from "../components/base/base.types";
import { checkDuration, checkOptions, isSimilar } from "../errors/checks";
import { createError } from "../errors/create-error";
import { describeValue } from "../errors/shorten";
import type { UsageError } from "../errors/testurio-error";
import { isGiven, resolveComponent } from "../extend/contract";
import type { TestReporter } from "../recording/reporter";
import type { Severity, TestCaseMetadata } from "./execution.types";
import { isThenable } from "./handler-watch";
import type { TestCaseBuilder } from "./test-case-builder";
import type { TestScenarioConfig } from "./test-scenario";

/** Function in which the steps of a test case, of init() or of stop() are declared */
export type StepDeclaration = (test: TestCaseBuilder) => void;

const SEVERITIES: readonly Severity[] = ["blocker", "critical", "normal", "minor", "trivial"];
const OWNER = "scenario()";

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function isText(value: unknown): value is string {
	return typeof value === "string" && value.trim() !== "";
}

export function invalidArgument(
	place: { method: string; owner?: string },
	argument: string,
	expected: string,
	received: unknown,
	hint?: string
): UsageError {
	return createError("ERR_INVALID_ARGUMENT", { ...place, argument, expected, received: describeValue(received), hint });
}

function invalidOption(path: string, expected: string, value: unknown, hint?: string): UsageError {
	const received = describeValue(value);
	return createError("ERR_INVALID_OPTION", { owner: OWNER, path, expected, received, hint });
}

// ─── Components ───

export function isComponent(value: unknown): value is Component {
	return isObject(value) && isText(value.name) && typeof value.createStepBuilder === "function";
}

/** Help for the things that are most often given in the place of a component */
export function componentHint(value: unknown): string | undefined {
	if (typeof value === "function") return "create the component with new.";
	if (typeof value === "string") return "pass the component object, not its name.";
	if (!isObject(value)) return undefined;
	const isAdapter = ["createPublisher", "createSubscriber", "getClient"].some((name) => name in value);
	if (isAdapter) {
		return 'wrap the adapter in a component, for example new DataSource("db", { adapter }) or new Publisher("events", { adapter }).';
	}
	return Array.isArray(value) ? "pass the components in one flat list." : undefined;
}

type Named = Pick<Component, "name" | "kind">;

export function duplicateComponent(first: Named, second: Named): UsageError {
	const { name, kind } = first;
	return createError("ERR_DUPLICATE_COMPONENT", { name, typeA: kind, typeB: second.kind });
}

/** The same object, or one that differs only in the steps of withSteps() */
function listedTwice({ name, kind }: Named): UsageError {
	return createError("ERR_DUPLICATE_COMPONENT", {
		name,
		typeA: kind,
		typeB: kind,
		what: "The same component is listed twice:",
		hint: "list it once, with or without the steps of withSteps(). use() takes both.",
	});
}

function checkComponents(_owner: string, path: string, value: unknown): void {
	if (!Array.isArray(value)) throw invalidOption(path, "a list of components", value);
	const byName = new Map<string, Component>();
	// Not forEach(), which skips the holes of a list
	for (const [index, component] of value.entries()) {
		if (!isComponent(component) && !isGiven(component)) {
			throw invalidOption(`${path}[${index}]`, "a component", component, componentHint(component));
		}
		const { component: running } = resolveComponent(component);
		const other = byName.get(running.name);
		if (other) throw other === running ? listedTwice(other) : duplicateComponent(other, running);
		byName.set(running.name, running);
	}
}

// ─── scenario() ───

const RULES = {
	name: {
		required: true,
		check: (_: string, path: string, value: unknown) => {
			if (!isText(value)) throw invalidOption(path, "a text that is not empty", value);
		},
	},
	description: (_: string, path: string, value: unknown) => {
		if (typeof value !== "string") throw invalidOption(path, "a text", value);
	},
	components: checkComponents,
	timeout: checkDuration,
	stopTimeout: checkDuration,
	failOnWarnings: (_: string, path: string, value: unknown) => {
		if (typeof value !== "boolean") throw invalidOption(path, "true or false", value);
	},
	metadata: (_: string, path: string, value: unknown) => {
		if (!isObject(value)) throw invalidOption(path, "an object", value);
	},
};

export function checkConfig(config: unknown): asserts config is TestScenarioConfig {
	const known = Object.keys(RULES);
	for (const name of isObject(config) ? Object.keys(config) : []) {
		if (known.includes(name)) continue;
		const similar = known.find((option) => isSimilar(option, name));
		const hint =
			name === "recording"
				? "the option was removed. Read steps[].metadata in a reporter, it holds the messages of each step."
				: similar && `did you mean "${similar}"?`;
		throw createError("ERR_INVALID_OPTION", {
			owner: OWNER,
			path: name,
			expected: `one of ${known.join(", ")}`,
			received: "an unknown option",
			hint,
		});
	}
	checkOptions(OWNER, config, RULES);
}

// ─── Functions with steps ───

/** The function of testCase(), before(), after(), init() or stop(), checked when it is given */
export function checkDeclaration(place: { method: string; owner?: string }, name: string, value: unknown): void {
	if (typeof value !== "function") throw invalidArgument(place, "builder", "a function that declares steps", value);
	if (types.isAsyncFunction(value)) throw createError("ERR_ASYNC_BUILDER", { method: place.method, name });
}

/** Call it. A returned promise is an error that could not be seen when the function was given. */
export function callDeclaration(method: string, name: string, declare: StepDeclaration, test: TestCaseBuilder): void {
	const returned: unknown = declare(test);
	if (!isThenable(returned)) return;
	// Its own error would only end the process: the steps after an await are lost anyway
	Promise.resolve(returned).catch(() => {});
	throw createError("ERR_ASYNC_BUILDER", { method, name });
}

// ─── testCase() ───

export function checkTestCaseName(value: unknown): void {
	if (!isText(value)) throw invalidArgument({ method: "testCase" }, "name", "a text that is not empty", value);
}

export function checkText(method: string, owner: string, argument: string, value: unknown): void {
	if (typeof value !== "string") throw invalidArgument({ method, owner }, argument, "a text", value);
}

export function checkSeverity(method: string, owner: string, value: unknown): void {
	if (SEVERITIES.some((severity) => severity === value)) return;
	const expected = `one of ${SEVERITIES.map((severity) => `"${severity}"`).join(", ")}`;
	throw invalidArgument({ method, owner }, method === "testCase" ? "metadata.severity" : "value", expected, value);
}

/** The third argument of testCase() */
export function checkMetadata(owner: string, metadata: TestCaseMetadata | undefined): void {
	if (metadata === undefined) return;
	const method = "testCase";
	if (!isObject(metadata)) throw invalidArgument({ method, owner }, "metadata", "an object", metadata);
	const { severity, tags, issues, labels, id, epic, feature, story, description } = metadata;
	for (const [name, value] of Object.entries({ id, epic, feature, story, description })) {
		if (value !== undefined) checkText(method, owner, `metadata.${name}`, value);
	}
	if (severity !== undefined) checkSeverity(method, owner, severity);
	for (const [name, list] of Object.entries({ tags, issues })) {
		if (list === undefined) continue;
		if (!Array.isArray(list)) throw invalidArgument({ method, owner }, `metadata.${name}`, "a list of texts", list);
		for (const [index, value] of list.entries()) checkText(method, owner, `metadata.${name}[${index}]`, value);
	}
	if (labels === undefined) return;
	if (!isObject(labels)) throw invalidArgument({ method, owner }, "metadata.labels", "an object with texts", labels);
	for (const [name, value] of Object.entries(labels)) checkText(method, owner, `metadata.labels.${name}`, value);
}

// ─── addReporter() ───

const REPORTER_METHODS = [
	"onStart",
	"onTestCaseStart",
	"onStepStart",
	"onStepComplete",
	"onTestCaseComplete",
	"onComplete",
	"onError",
] as const satisfies ReadonlyArray<keyof TestReporter>;

export function checkReporter(place: { method: string; owner?: string }, value: unknown): void {
	if (!isObject(value) || !isText(value.name)) {
		const hint = typeof value === "function" ? "create the reporter with new." : undefined;
		throw invalidArgument(place, "reporter", "a reporter object with a name", value, hint);
	}
	for (const method of REPORTER_METHODS) {
		if (value[method] === undefined || typeof value[method] === "function") continue;
		throw invalidArgument(place, `reporter.${method}`, "a function", value[method]);
	}
}

// ─── run() ───

export function checkTestCases(scenario: string, groups: readonly unknown[]): void {
	const check = (path: string, value: unknown) => {
		if (isObject(value) && isText(value.name) && typeof value.execute === "function") return;
		const hint = Array.isArray(value)
			? "a list may not hold another list: run([a, b], c) runs a and b one after another, and c at the same time."
			: undefined;
		const place = { method: "run", owner: `scenario "${scenario}"` };
		throw invalidArgument(place, path, "a test case made by testCase()", value, hint);
	};
	for (const [index, group] of groups.entries()) {
		const path = `testCases[${index}]`;
		if (!Array.isArray(group)) check(path, group);
		else for (const [position, value] of group.entries()) check(`${path}[${position}]`, value);
	}
}
