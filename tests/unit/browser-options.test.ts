/**
 * T-30: every method that takes a signal gets that of the step, beside the one of the test.
 */

import { describe, expect, it } from "vitest";
import { isOptions, VALUES_BEFORE_OPTIONS, withSignal } from "../../packages/browser/src/options-place";

function signalOf(args: readonly unknown[]): AbortSignal | undefined {
	const options = args.at(-1);
	const signal: unknown = isOptions(options) ? Reflect.get(options, "signal") : undefined;
	return signal instanceof AbortSignal ? signal : undefined;
}

describe("T-30: the signal of a call", () => {
	it.each(Object.entries(VALUES_BEFORE_OPTIONS))("%s()", (method, count) => {
		const values = Array.from({ length: count }, (_, index) => `value ${index}`);
		const [step, own] = [new AbortController(), new AbortController()];
		for (const given of [values, [...values, { timeout: 5 }]]) {
			const args = withSignal(method, given, step.signal);
			expect(args).toHaveLength(count + 1);
			expect(args.slice(0, count)).toEqual(values);
			expect(args.at(-1)).toMatchObject(given.length > count ? { timeout: 5 } : {});
			expect(signalOf(args)).toBe(step.signal);
		}
		const joined = () => signalOf(withSignal(method, [...values, { signal: own.signal }], step.signal));
		const [byStep, byOwn] = [joined(), joined()];
		expect([byStep?.aborted, byOwn?.aborted]).toEqual([false, false]);
		own.abort(new Error("by the test"));
		expect(byOwn?.reason).toEqual(new Error("by the test"));
		const other = withSignal(method, [...values, { signal: new AbortController().signal }], step.signal);
		step.abort(new Error("by the step"));
		expect(signalOf(other)?.reason).toEqual(new Error("by the step"));
	});

	it("toHaveAttribute() without a value, and a method that is not known", () => {
		const { signal } = new AbortController();
		expect(withSignal("toHaveAttribute", ["title"], signal)).toEqual(["title", { signal }]);
		expect(withSignal("toHaveAttribute", ["title", { timeout: 5 }], signal)).toEqual(["title", { timeout: 5, signal }]);
		expect(withSignal("newAction", ["x"], signal)).toEqual(["x"]);
		expect(withSignal("click", [{}, "too many"], signal)).toEqual([{}, "too many"]);
	});
});
