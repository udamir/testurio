/**
 * What a wait step tells when it does not get its message.
 */

import { TimeoutError } from "testurio";
import { ArrivalLog, type Step } from "testurio/internal";
import { describe, expect, it } from "vitest";
import { HookComponent, handler, hookStep, waitStep } from "../helpers/hook-component";

async function failure(run: Promise<unknown>): Promise<TimeoutError> {
	const error = await run.then(
		() => undefined,
		(reason: unknown) => reason
	);
	if (error instanceof TimeoutError) return error;
	throw new Error("Expected a TimeoutError", { cause: error });
}

async function createWait(params: object = {}): Promise<{ component: HookComponent; wait: Step }> {
	const component = new HookComponent("api");
	const wait = waitStep(component, { messageType: "pong", params });
	await component.registerHook(wait, true);
	return { component, wait };
}

describe("rejected waits", () => {
	it("T-HOK-21: a wait that failed before its step began gives the original error", async () => {
		const component = new HookComponent();
		const original = new Error("Assertion failed: n is 2");
		const fail = () => {
			throw original;
		};
		const wait = waitStep(component, { handlers: [handler("assert", fail), handler("mockEvent")] });
		await component.registerHook(wait, true);

		await expect(component.receive({ type: "m", payload: 1 })).rejects.toBe(original);
		// The next message must not reach the wait again
		expect(await component.receive({ type: "m", payload: 2 })).toMatchObject({ decision: "none" });

		await expect(component.executeStep(wait)).rejects.toBe(original);
		// For the case that the step does not run any more. The test case leaves out what a step has told.
		expect(component.getUnhandledErrors()).toEqual([original]);
	});
});

describe("ERR_WAIT_TIMEOUT", () => {
	it("T-HOK-22: nothing arrived", async () => {
		const { component, wait } = await createWait();
		const error = await failure(component.executeStep(wait));

		expect(error.code).toBe("ERR_WAIT_TIMEOUT");
		expect(error.message.split("\n")).toEqual([
			'Timeout after 20ms: AsyncClient "api" waited for event "pong".',
			"  Arrived instead: nothing",
		]);
	});

	it("T-HOK-22: other types arrived", async () => {
		const { component, wait } = await createWait();
		for (const type of ["refused", "ping", "refused"]) await component.receive({ type, payload: 1 });
		const error = await failure(component.executeStep(wait));

		expect(error.message).toContain('Arrived instead: "refused" (2), "ping" (1)');
		expect(error.message).toContain("Fix: check the name");
	});

	it("T-HOK-22: the type arrived with another value", async () => {
		const { component, wait } = await createWait({ matcher: (payload: unknown) => payload === 2 });
		await component.receive({ type: "pong", payload: { n: 1 } });
		const error = await failure(component.executeStep(wait));

		expect(error.message).toMatch(/Arrived instead: "pong" \(1\), the first was \{\s*"n": 1\s*\}/);
		expect(error.details.nearest).toContain("its matcher did not accept it");
	});

	it("T-HOK-22: the matcher threw", async () => {
		const matcher = () => {
			throw new TypeError("no such field");
		};
		const { component, wait } = await createWait({ matcher });
		await component.receive({ type: "pong", payload: 1 });
		const error = await failure(component.executeStep(wait));

		expect(error.message).toContain("its matcher threw TypeError: no such field");
		expect(error.cause).toMatchObject({ code: "ERR_MATCHER_THREW", details: { component: "api", operation: "pong" } });
	});

	it("T-HOK-22: another hook took it", async () => {
		const component = new HookComponent("api");
		const first = waitStep(component, { messageType: "pong" });
		const second = waitStep(component, { messageType: "pong" });
		const steps = [hookStep(component, { messageType: "x" }), first, second];
		for (const step of steps) await component.registerHook(step, step.mode === "wait");
		await component.receive({ type: "pong", payload: 1 });

		const { details } = await failure(component.executeStep(second, { steps }));
		expect(details.nearest).toBe('waitEvent("pong") in step 2 took it');
		expect(details.hint).toContain('step 2 waitEvent("pong") took it');
	});

	it("T-HOK-22: a later step causes it", async () => {
		const { component, wait } = await createWait();
		const send: Step = { ...hookStep(component, { messageType: "pong" }), type: "sendEvent", mode: "action" };
		const { details } = await failure(component.executeStep(wait, { steps: [wait, send] }));

		expect(details.hint).toBe('move waitEvent("pong") behind step 2 sendEvent("pong"), which causes it.');
	});

	it("T-HOK-22: an abort ends the wait with its reason", async () => {
		const { component, wait } = await createWait();
		const controller = new AbortController();
		const reason = new Error("test case is over");
		const running = component.executeStep(wait, { signal: controller.signal });
		controller.abort(reason);

		await expect(running).rejects.toBe(reason);
	});

	it("T-HOK-23: many types and large payloads stay short", async () => {
		const { component, wait } = await createWait({ matcher: () => false });
		await component.receive({ type: "pong", payload: "x".repeat(1_000_000) });
		for (let i = 0; i < 199; i++) await component.receive({ type: `type${i}`, payload: "x".repeat(1_000_000) });

		const { message } = await failure(component.executeStep(wait));

		expect(message).toContain('"pong" (1), the first was "xxx');
		expect(message).toContain("and 195 more");
		expect(message.match(/"type\d+"/g)).toHaveLength(4);
		expect(message.match(/x+/g)?.every((value) => value.length <= 200)).toBe(true);
		expect(message.length).toBeLessThan(1000);
	});

	it("T-HOK-23: keeps the names and samples of 50 types only", () => {
		const log = new ArrivalLog();
		for (let i = 0; i < 200; i++) log.note(`type${i}`, "x".repeat(1000));

		expect(log.arrivals).toHaveLength(50);
		expect(log.arrivals.every(({ sample }) => sample.length <= 200)).toBe(true);
		expect(log.more).toBe(150);
	});
});
