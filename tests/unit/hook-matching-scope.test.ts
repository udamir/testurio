/**
 * Hook Matching Scope — task 046
 *
 * Pure-predicate tests for the optional `testCaseId` filter on the hook-matching
 * primitive `dispatch()` and the scoped-clear
 * behavior of `clearUnhandledErrors`. These lock the per-test-case isolation rule
 * used to keep parallel test cases from resolving each other's hooks or wiping
 * each other's in-flight unhandled errors.
 *
 * No emulated components / network I/O — the eligibility rule is tested via a
 * minimal ServiceComponent subclass with hand-built Hook fixtures.
 */

import type { ITestCaseContext } from "testurio/internal";
import { describe, expect, it } from "vitest";
import type { Hook } from "../../packages/core/src/components/base/hook.types";
import { ServiceComponent } from "../../packages/core/src/components/base/service.component";
import type { Step } from "../../packages/core/src/components/base/step.types";

/**
 * Minimal concrete ServiceComponent that exposes the protected matchers and the
 * error-tracking primitives for direct unit testing.
 */
class TestComponent extends ServiceComponent {
	constructor() {
		// Protocol is unused by the matching/error primitives under test.
		super("test", {} as never);
	}

	// --- Test seams -----------------------------------------------------------
	setHooks(hooks: Hook[]): void {
		for (const hook of hooks) this.hooks.add(hook);
	}

	matchOne(message: unknown, testCaseId?: string): Hook | null {
		return this.dispatch(message, { testCaseId }).hooks[0] ?? null;
	}

	matchAll(message: unknown, testCaseId?: string): Hook[] {
		return [...this.dispatch(message, { testCaseId }).hooks];
	}

	track(error: Error, testCaseId?: string): void {
		this.trackUnhandledError(error, testCaseId);
	}

	// --- Abstract stubs (unused by these tests) -------------------------------
	createStepBuilder(_context: ITestCaseContext): unknown {
		return {};
	}
	async executeStep(_step: Step): Promise<void> {}
	protected createHookMatcher(_step: Step): (message: unknown) => boolean {
		return () => false;
	}
	protected async executeHandler<TContext = unknown>(_step: Step, _context: TContext): Promise<void> {}
	protected async doStart(): Promise<void> {}
	protected async doStop(): Promise<void> {}
}

function createStep(): Step {
	return { id: "step", type: "onMessage", component: new TestComponent(), params: {}, handlers: [], mode: "hook" };
}

/**
 * Build a Hook fixture that matches any message, tagged with the given ownership.
 */
function makeHook(opts: { testCaseId?: string; persistent: boolean; resolved?: boolean }): Hook {
	return {
		id: `hook_${opts.testCaseId ?? "persistent"}_${Math.random()}`,
		stepId: "step",
		testCaseId: opts.testCaseId,
		isMatch: () => true,
		step: createStep(),
		persistent: opts.persistent,
		resolved: opts.resolved,
	};
}

describe("hook matching scope (task 046)", () => {
	describe("the first hook", () => {
		it("returns only the hook owned by the requested test case", () => {
			const c = new TestComponent();
			const a = makeHook({ testCaseId: "tc_A", persistent: false });
			const b = makeHook({ testCaseId: "tc_B", persistent: false });
			c.setHooks([b, a]);

			expect(c.matchOne({}, "tc_A")).toBe(a);
			expect(c.matchOne({}, "tc_B")).toBe(b);
		});

		it("skips hooks owned by other test cases", () => {
			const c = new TestComponent();
			c.setHooks([makeHook({ testCaseId: "tc_B", persistent: false })]);

			expect(c.matchOne({}, "tc_A")).toBeNull();
		});

		it("always considers persistent (scenario-level) hooks", () => {
			const c = new TestComponent();
			const persistent = makeHook({ testCaseId: undefined, persistent: true });
			c.setHooks([persistent]);

			expect(c.matchOne({}, "tc_A")).toBe(persistent);
			expect(c.matchOne({}, "tc_ANY")).toBe(persistent);
		});

		it("preserves legacy behavior when testCaseId is omitted", () => {
			const c = new TestComponent();
			const b = makeHook({ testCaseId: "tc_B", persistent: false });
			c.setHooks([b]);

			// No scoping → first shape-matching hook regardless of owner.
			expect(c.matchOne({})).toBe(b);
		});

		it("skips resolved hooks", () => {
			const c = new TestComponent();
			c.setHooks([makeHook({ testCaseId: "tc_A", persistent: false, resolved: true })]);

			expect(c.matchOne({}, "tc_A")).toBeNull();
		});
	});

	describe("all hooks", () => {
		it("collects only the requesting test case's hooks plus persistent ones", () => {
			const c = new TestComponent();
			const a = makeHook({ testCaseId: "tc_A", persistent: false });
			const b = makeHook({ testCaseId: "tc_B", persistent: false });
			const persistent = makeHook({ testCaseId: undefined, persistent: true });
			c.setHooks([a, b, persistent]);

			const scoped = c.matchAll({}, "tc_A");
			expect(scoped).toContain(a);
			expect(scoped).toContain(persistent);
			expect(scoped).not.toContain(b);
		});

		it("collects all shape-matching hooks when testCaseId is omitted", () => {
			const c = new TestComponent();
			const a = makeHook({ testCaseId: "tc_A", persistent: false });
			const b = makeHook({ testCaseId: "tc_B", persistent: false });
			c.setHooks([a, b]);

			expect(c.matchAll({})).toEqual([a, b]);
		});
	});

	describe("clearUnhandledErrors scoping", () => {
		it("clears the given test case's and scenario-level errors, retaining others", () => {
			const c = new TestComponent();
			c.track(new Error("A"), "tc_A");
			c.track(new Error("B"), "tc_B");
			c.track(new Error("scenario"), undefined);

			c.clearUnhandledErrors("tc_A");

			const remaining = c.getUnhandledErrorEntries();
			expect(remaining.map((e) => e.testCaseId)).toEqual(["tc_B"]);
		});

		it("clears everything when testCaseId is omitted (legacy)", () => {
			const c = new TestComponent();
			c.track(new Error("A"), "tc_A");
			c.track(new Error("scenario"), undefined);

			c.clearUnhandledErrors();

			expect(c.getUnhandledErrorEntries()).toHaveLength(0);
		});
	});
});
