/**
 * What counts as a failed assertion, and what is recorded about it.
 */

import type { AssertionResult } from "testurio";
import { AssertionFailedError, expect as texpect } from "testurio";
import { BaseHookBuilder, type Handler, runAssertion, type Step } from "testurio/internal";
import { assert, describe, expect, it } from "vitest";
import { HookComponent, handler, hookStep } from "../helpers/hook-component";

class AssertBuilder extends BaseHookBuilder {
	assert(description: string | undefined, predicate: (value: unknown) => unknown): this {
		return this.addHandler({ type: "assert", description, params: { predicate } });
	}
}

function declare(predicate: (value: unknown) => unknown, description?: string): { step: Step; handler: Handler } {
	const step = hookStep(new HookComponent());
	new AssertBuilder(step).assert(description, predicate);
	return { step, handler: step.handlers[0] };
}

async function run(predicate: (value: unknown) => unknown, description?: string, value: unknown = { id: 7 }) {
	const { step, handler } = declare(predicate, description);
	const error = await runAssertion(step, handler, value).then(
		() => undefined,
		(reason: unknown) => reason
	);
	const [recorded] = step.metadata?.assertions as AssertionResult[];
	return { error, recorded };
}

describe("runAssertion", () => {
	it.each([
		[false, "false"],
		[0, "0"],
		[Number.NaN, "NaN"],
		[null, "null"],
		["", '""'],
		[0n, "0n"],
	])("T-HOK-15: a predicate that returns %s fails and names the value", async (returned, text) => {
		const { error } = await run(() => returned, "is valid");

		expect(error).toBeInstanceOf(AssertionFailedError);
		expect(error).toMatchObject({ code: "ERR_ASSERTION", details: { description: "is valid", returned: text } });
		expect(String(error)).toContain("Assertion failed: is valid\n");
		expect(String(error)).toContain(`The predicate returned ${text}.`);
		expect(String(error)).toContain('"id": 7');
	});

	it.each([
		["undefined", undefined],
		["true", true],
		["a text", "x"],
		["an object", {}],
		["a promise of undefined", Promise.resolve(undefined)],
	])("T-HOK-16: a predicate that returns %s passes", async (_, returned) => {
		expect(await run(() => returned, "ok")).toEqual({
			error: undefined,
			recorded: { passed: true, description: "ok" },
		});
	});

	it("T-HOK-16: a promise of 0 fails", async () => {
		expect((await run(() => Promise.resolve(0))).error).toMatchObject({ code: "ERR_ASSERTION" });
	});

	it.each([null, undefined])("T-HOK-19: a transform that returns %s does not end the chain", async (value) => {
		const component = new HookComponent();
		const seen: unknown[] = [];
		const handlers = [handler("transform", () => value), handler("assert", (payload) => void seen.push(payload))];
		await component.registerHook(hookStep(component, { handlers }));

		const result = await component.receive({ type: "m", payload: "original" }, { proxy: true });

		expect(seen).toEqual([value]);
		expect(result).toEqual({ decision: "forward", message: value });
	});

	it("T-HOK-19: drop() ends the chain", async () => {
		const component = new HookComponent();
		await component.registerHook(hookStep(component, { handlers: [handler("drop"), handler("assert")] }));

		expect(await component.receive({ type: "m", payload: 1 })).toEqual({ decision: "drop" });
		expect(component.log).toEqual([]);
	});

	it("T-HOK-20: records value and place of a failed predicate", async () => {
		const { recorded } = await run(() => false, "has a name", { id: 7 });

		expect(recorded).toMatchObject({ passed: false, description: "has a name", actual: { id: 7 } });
		expect(recorded.error).toContain("Assertion failed: has a name");
		expect(recorded.sourceLocation).toMatch(/^tests\/unit\/assertion-runner\.test\.ts:\d+:\d+$/);
	});

	it("T-HOK-20: records expected and actual of expect() and keeps its error", async () => {
		const { error, recorded } = await run(() => texpect(1).toBe(2), "one");

		expect(error).toMatchObject({ name: "ExpectAssertionError", code: "ERR_EXPECT" });
		expect(recorded).toMatchObject({ passed: false, expected: 2, actual: 1 });
		expect(recorded.sourceLocation).toContain("tests/unit/assertion-runner.test.ts:");
	});

	it("T-HOK-20: keeps the error of another assertion library", async () => {
		let thrown: unknown;
		const { error, recorded } = await run(() => {
			try {
				assert.equal(1, 2, "numbers");
			} catch (reason) {
				thrown = reason;
				throw reason;
			}
		});

		expect(error).toBe(thrown);
		expect(error).toMatchObject({ name: "AssertionError" });
		expect(recorded).toMatchObject({ passed: false, expected: 2, actual: 1, error: "numbers: expected 1 to equal 2" });
	});
});
