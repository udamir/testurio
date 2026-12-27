/**
 * Which hooks get a message, and which of them decides about it.
 */

import { type Hook, HookIndex, type Step } from "testurio/internal";
import { describe, expect, it } from "vitest";
import { HookComponent, handler, hookStep, waitStep } from "../helpers/hook-component";

const message = (payload: unknown = 1, type = "m") => ({ type, payload });

describe("matching rule", () => {
	it.each(["hook first", "wait first"])("T-HOK-01: a hook and a wait both get one message, %s", async (order) => {
		const component = new HookComponent();
		const on = hookStep(component, { id: "on", handlers: [handler("assert")] });
		const wait = waitStep(component, { id: "wait", handlers: [handler("assert")] });
		for (const step of order === "hook first" ? [on, wait] : [wait, on]) {
			await component.registerHook(step, step.mode === "wait");
		}

		await component.receive(message({ n: 1 }));
		await component.executeStep(wait);

		expect(component.log).toEqual(['on:assert:{"n":1}', 'wait:assert:{"n":1}']);
		expect(component.getAllHooks().map((hook) => hook.callCount)).toEqual([1, 1]);
	});

	it("T-HOK-02: all hooks run in the order of declaration with the original message, the mock answers once", async () => {
		const component = new HookComponent();
		await component.registerHook(hookStep(component, { id: "a", handlers: [handler("transform", () => "changed")] }));
		await component.registerHook(hookStep(component, { id: "b", handlers: [handler("assert")] }));
		await component.registerHook(hookStep(component, { id: "mock", handlers: [handler("mockEvent", () => "answer")] }));
		await component.registerHook(hookStep(component, { id: "c", handlers: [handler("assert")] }));

		expect(await component.receive(message("original"))).toEqual({ decision: "answer", answer: "answer" });

		expect(component.log).toEqual([
			'a:transform:"original"',
			'b:assert:"original"',
			'mock:mockEvent:"original"',
			'c:assert:"original"',
		]);
	});

	it("T-HOK-02: a hook that fails does not stop the others and belongs to its test case", async () => {
		const component = new HookComponent();
		const failure = new Error("boom");
		const fail = () => {
			throw failure;
		};
		await component.registerHook(hookStep(component, { handlers: [handler("assert", fail)] }));
		await component.registerHook(hookStep(component, { handlers: [handler("mockEvent", () => "answer")] }));

		expect(await component.receive(message())).toEqual({ decision: "answer", answer: "answer", failed: true });
		expect(component.getUnhandledErrorEntries()).toEqual([{ error: failure, testCaseId: "tc_a" }]);
	});

	it("T-HOK-03: two waits get two messages in their order", async () => {
		const component = new HookComponent();
		const waits = [waitStep(component, { id: "w1" }), waitStep(component, { id: "w2" })];
		for (const step of waits) {
			step.handlers.push(handler("assert"));
			await component.registerHook(step, true);
		}

		await component.receive(message("first"));
		await component.receive(message("second"));
		for (const step of waits) await component.executeStep(step);

		expect(component.log).toEqual(['w1:assert:"first"', 'w2:assert:"second"']);
	});

	it("T-HOK-03: with one message the second wait names the first one as the step that took it", async () => {
		const component = new HookComponent();
		const steps = [waitStep(component), waitStep(component)];
		for (const step of steps) await component.registerHook(step, true);

		await component.receive(message());
		await component.executeStep(steps[0], { steps });

		await expect(component.executeStep(steps[1], { steps })).rejects.toMatchObject({
			code: "ERR_WAIT_TIMEOUT",
			details: { hint: expect.stringContaining('step 1 waitEvent("m") took it') },
		});
	});

	it.each([
		["answer", handler("mockEvent", () => "A"), handler("mockEvent", () => "B"), { decision: "answer", answer: "A" }],
		["drop", handler("drop"), handler("mockEvent", () => "B"), { decision: "drop" }],
		[
			"transform in a proxy",
			handler("transform", () => "changed"),
			handler("mockEvent", () => "B"),
			{ decision: "forward", message: "changed" },
		],
	])("T-HOK-04: the first of two deciding hooks decides, the other runs without its answer: %s", async (_, first, second, expected) => {
		const component = new HookComponent();
		await component.registerHook(hookStep(component, { id: "a", handlers: [first] }));
		await component.registerHook(hookStep(component, { id: "b", handlers: [handler("assert"), second] }));

		expect(await component.receive(message("original"), { proxy: true })).toEqual(expected);
		expect(component.log.filter((entry) => entry.startsWith("b"))).toEqual(['b:assert:"original"']);
	});

	it("T-HOK-05: the mock of the test case answers before the mock of init()", async () => {
		const component = new HookComponent();
		const answer = (id: string, testCaseId?: string) =>
			component.registerHook(hookStep(component, { id, testCaseId, handlers: [handler("mockEvent", () => id)] }));
		await answer("init", undefined);
		await answer("own", "tc_a");

		expect(await component.receive(message(), { testCaseId: "tc_a" })).toMatchObject({ answer: "own" });
		expect(await component.receive(message(), { testCaseId: "tc_b" })).toMatchObject({ answer: "init" });
		component.clearHooks("tc_a");
		expect(await component.receive(message())).toMatchObject({ answer: "init" });
	});

	it("T-HOK-08: overlapping hooks of two test cases fail both, only when a component asks for it", async () => {
		const component = new HookComponent("srv", true);
		await component.registerHook(hookStep(component, { testCaseId: "tc_a", testCaseName: "A" }));
		await component.registerHook(hookStep(component, { testCaseId: "tc_b", testCaseName: "B" }));

		const { overlap, observers } = component.select(message());

		expect(observers).toEqual([]);
		expect(overlap).toMatchObject({
			code: "ERR_OVERLAPPING_MOCK",
			details: { testCaseA: "A", testCaseB: "B", operation: "m", component: "srv" },
		});
		expect(component.getUnhandledErrorEntries().map(({ testCaseId }) => testCaseId)).toEqual(["tc_a", "tc_b"]);
		expect(component.select(message(), { exclusive: false }).observers).toHaveLength(2);
	});

	it("T-HOK-10: two mocks without a matcher overlap at registration", async () => {
		const component = new HookComponent("srv", true);
		const mock = (testCaseId: string, matcher?: () => boolean) =>
			hookStep(component, { testCaseId, params: { matcher }, handlers: [handler("mockEvent")] });
		await component.registerHook(mock("tc_a"));

		await expect(component.registerHook(mock("tc_b"))).rejects.toMatchObject({ code: "ERR_OVERLAPPING_MOCK" });
		await component.registerHook(mock("tc_c", () => false));
		await component.registerHook(mock("tc_a"));
		expect(component.getUnhandledErrorEntries().map(({ testCaseId }) => testCaseId)).toEqual(["tc_a"]);
	});
});

/** Deterministic random numbers, so that a failing seed can be repeated */
function random(seed: number): (limit: number) => number {
	let state = seed + 1;
	return (limit) => {
		state = (state * 48271) % 2147483647;
		return state % limit;
	};
}

function indexedHook(id: number, type: string | undefined, testCaseId: string | undefined): Hook {
	const step = { id: `step${id}` } as Step;
	const isPrefix = type?.endsWith("/");
	return {
		id: `hook${id}`,
		stepId: step.id,
		step,
		testCaseId,
		persistent: testCaseId === undefined,
		messageTypes: type === undefined || isPrefix ? undefined : [type],
		typePrefix: isPrefix ? type : undefined,
		isMatch: (value) => type === undefined || (isPrefix ? String(value).startsWith(type) : value === type),
	};
}

describe("hook index", () => {
	it("T-HOK-28: finds, resolves and removes the same hooks as a linear scan", () => {
		for (let seed = 0; seed < 2000; seed++) {
			const next = random(seed);
			// Every 100th seed has the full size, the others are small and quick
			const size = seed % 100 === 0 ? 1000 : 30;
			const testCases = seed % 100 === 0 ? 50 : 4;
			const types = seed % 100 === 0 ? 100 : 5;
			const index = new HookIndex();
			let list: Hook[] = [];
			for (let i = 0; i < size; i++) {
				const name = `t${next(types)}`;
				const type = [undefined, `GET /${name}/`, `GET /${name}/a/`, "GET /", `GET /${name}/a/1`][next(20)] ?? name;
				const hook = indexedHook(i, type, next(10) === 0 ? undefined : `tc${next(testCases)}`);
				index.add(hook);
				list.push(hook);
			}

			for (let round = 0; round < 12; round++) {
				const name = `t${next(types)}`;
				const type = [name, `GET /${name}/1`, `GET /${name}/a/1`][next(3)];
				const matching = (hooks: Iterable<Hook>) => [...hooks].filter((hook) => !hook.resolved && hook.isMatch(type));
				expect(matching(index.candidates(type))).toEqual(matching(list));

				const some = list[next(size)];
				if (some) {
					expect(index.byId(some.id)).toBe(some);
					expect(index.byStepId(some.stepId)).toBe(some);
				}
				const action = next(3);
				if (action === 0 && some) some.resolved = true;
				if (action === 1 && some) {
					index.remove(some);
					list = list.filter((hook) => hook !== some);
					expect(index.byStepId(some.stepId)).toBeUndefined();
				}
				if (action === 2) {
					const testCaseId = `tc${next(testCases)}`;
					index.removeTestCase(testCaseId);
					list = list.filter((hook) => hook.testCaseId !== testCaseId);
				}
				expect([...index]).toEqual(list);
			}
		}
	});

	it("T-HOK-29: hooks removed during a chain end normally, no hook of another test case is lost", async () => {
		const component = new HookComponent();
		let release: (() => void) | undefined;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const handlers = [handler("assert", () => gate), handler("assert")];
		await component.registerHook(hookStep(component, { id: "a1", handlers }));
		await component.registerHook(hookStep(component, { id: "a2", handlers: [handler("mockEvent", () => "A")] }));
		await component.registerHook(hookStep(component, { id: "b", testCaseId: "tc_b" }));

		const running = component.receive(message(), { testCaseId: "tc_a" });
		component.clearHooks("tc_a");
		release?.();

		expect(await running).toEqual({ decision: "answer", answer: "A" });
		expect(component.log.map((entry) => entry.split(":")[0])).toEqual(["a1", "a1", "a2"]);
		expect(component.getAllHooks().map((hook) => hook.stepId)).toEqual(["b"]);
	});
});
