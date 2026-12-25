/**
 * Handlers that work the same in every component.
 */

import { Publisher, Subscriber, TestScenario, TesturioError, testCase, ValidationError } from "testurio";
import type { Component, Step } from "testurio/internal";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { type AnyHook, call, type Exchange, idleComponents, RECEIVERS } from "../helpers/all-components";
import { createFakeMQAdapter } from "../mocks/fakeMQAdapter";

type Receiver = keyof typeof RECEIVERS;
const ALL = Object.keys(RECEIVERS) as Receiver[];
const WITH_TRANSFORM = ALL.filter((name) => name !== "DataSource");

/** Every error that the component gave, in its steps and outside of them */
async function run(receiver: Receiver, addHandlers: (hook: AnyHook) => void) {
	const { components, target, build }: Exchange = await RECEIVERS[receiver]();
	const steps = vi.spyOn(target, "executeStep");
	const result = await new TestScenario({ name: receiver, components }).run(
		testCase("exchange", (test) => addHandlers(build(test)))
	);
	const rejected = steps.mock.settledResults.filter(({ type }) => type === "rejected").map(({ value }) => value);
	return { result, errors: [...rejected, ...(target.getUnhandledErrors?.() ?? [])] };
}

describe("assert() of every component", () => {
	it.each([
		["false", false],
		["0", 0],
		["NaN", Number.NaN],
		["null", null],
		['""', ""],
		["0n", 0n],
	])("T-HOK-17: fails with the same text for %s", async (text, returned) => {
		const errors = await Promise.all(
			ALL.map(async (receiver) => {
				const { result, errors } = await run(receiver, (hook) => hook.assert("n is right", () => returned));
				expect(result.passed, receiver).toBe(false);
				// The error of the test case tells more when a step of another component failed
				const cause = `${receiver}: ${result.testCases[0].error}`;
				expect(errors[0], cause).toMatchObject({ name: "AssertionFailedError", code: "ERR_ASSERTION" });
				return String(errors[0].message).split("\n").slice(0, 2);
			})
		);

		const expected = ["Assertion failed: n is right", `  The predicate returned ${text}.`];
		expect(errors).toEqual(ALL.map(() => expected));
	});

	it.each([
		["undefined", undefined],
		["true", true],
		["a text", "x"],
		["an object", {}],
		["-1", -1],
	])("T-HOK-17: passes for %s", async (_, returned) => {
		for (const receiver of ALL) {
			const { errors } = await run(receiver, (hook) => hook.assert("n is right", () => returned));
			expect(errors, receiver).toEqual([]);
		}
	});
});

describe("transform() and validate() of every component", () => {
	it.each(WITH_TRANSFORM)("T-HOK-18: an assertion after transform(() => null) runs on %s", async (receiver) => {
		const predicate = vi.fn((_value: unknown) => false);

		const { result, errors } = await run(receiver, (hook) => {
			call(hook, "transform", () => null);
			hook.assert("is reached", predicate);
		});

		expect(predicate.mock.calls).toEqual([[null]]);
		expect(errors[0]).toMatchObject({ code: "ERR_ASSERTION" });
		expect(result.passed).toBe(false);
	});

	it.each<[Receiver, string, string]>([
		["Client", "getItem", "response"],
		["Server", "getItem", "request"],
		["AsyncClient", "pong", "serverMessage"],
		["AsyncServer", "ping", "clientMessage"],
		["Subscriber", "orders", "message"],
	])("T-HOK-38: validate() without a schema fails on %s", async (receiver, operation, direction) => {
		const { result, errors } = await run(receiver, (hook) => {
			call(hook, "validate");
		});

		expect(result.passed).toBe(false);
		expect(errors[0]).toBeInstanceOf(ValidationError);
		expect(errors[0]).toMatchObject({ code: "ERR_NO_SCHEMA", details: { operation, direction } });
		expect(errors[0].message).toContain(`"${operation}" of ${receiver} "`);
		expect(errors[0].message).toContain("Registered: ");
	});
});

it("T-HOK-38: validate() names the operations that have a schema", async () => {
	const adapter = createFakeMQAdapter();
	const publisher = new Publisher("pub", { adapter });
	const subscriber = new Subscriber("sub", { adapter, schema: { deals: z.object({}), trades: z.object({}) } });
	const steps = vi.spyOn(subscriber, "executeStep");

	await new TestScenario({ name: "Schemas", components: [publisher, subscriber] }).run(
		testCase("orders", (test) => {
			call(test.use(publisher), "publish", "orders", { n: 1 });
			call(call(test.use(subscriber), "waitMessage", "orders") as object, "validate");
		})
	);

	const [{ value }] = steps.mock.settledResults;
	expect(value).toMatchObject({ code: "ERR_NO_SCHEMA", details: { operation: "orders", component: "sub" } });
	expect(value).toHaveProperty("message", expect.stringContaining("Registered: deals, trades"));
});

describe("mistakes inside of testurio", () => {
	const components: Array<[string, Component, string | undefined]> = Object.entries({
		client: "waitResponse",
		server: "waitRequest",
		asyncClient: "waitEvent",
		asyncServer: "waitMessage",
		publisher: undefined,
		subscriber: "waitMessage",
		dataSource: undefined,
	}).map(([name, wait]) => [name, Reflect.get(idleComponents(), name), wait]);

	const step = (component: Component, type: string): Step => ({
		id: "step_1",
		type,
		component,
		params: { messageType: "ping", eventType: "pong", topics: ["orders"] },
		handlers: [],
		mode: "wait",
	});

	async function failure(component: Component, type: string): Promise<TesturioError> {
		const error: unknown = await component.executeStep(step(component, type)).catch((reason: unknown) => reason);
		expect(error).toBeInstanceOf(TesturioError);
		return error as TesturioError;
	}

	it.each(components)("T-HOK-39: %s names an unknown type of step", async (_, component) => {
		const error = await failure(component, "unknownType");
		expect(error.code).toBe("ERR_INTERNAL");
		expect(error.message).toContain(`${component.constructor.name} "${component.name}"`);
		expect(error.message).toContain("unknownType");
	});

	it.each(
		components.filter(([, , wait]) => wait)
	)("T-HOK-39: %s names a wait without a hook", async (_, component, wait = "") => {
		const error = await failure(component, wait);
		expect(error.code).toBe("ERR_INTERNAL");
		expect(error.message).toContain(`${component.constructor.name} "${component.name}"`);
		expect(error.message).toContain(wait);
		expect(error.message).not.toMatch(/no pending|step_1|hook_/);
	});
});
