/**
 * Runs that Vitest starts while the one before goes on, also when nobody tells the end of that one.
 */

import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { RunOrder } from "../../packages/vitest/src/run-order";

/** What a reporter sees of Vitest, and the order in which its runs begin */
function reporter(beginLimit = 30_000) {
	const order = new RunOrder(beginLimit);
	const events: string[] = [];
	const vitest = { running: Promise.resolve(), waitForTestRunEnd: () => vitest.running };
	const start = (name: string, prepare = async () => {}) =>
		order.start(vitest, async () => {
			events.push(name);
			await prepare();
		});
	/** Time for all that does not wait */
	const settled = () => delay(20);
	return { order, events, vitest, start, settled };
}

describe("T-138: RunOrder", () => {
	it("begins a run when the one before has ended, each in its turn", async () => {
		const { order, events, start, settled } = reporter();
		await start("a");
		const later = [start("b"), start("c")];
		await settled();
		expect(events).toEqual(["a"]);
		order.end();
		await later[0];
		await settled();
		expect(events).toEqual(["a", "b"]);
		order.end();
		await later[1];
		expect(events).toEqual(["a", "b", "c"]);
		order.end();
		await start("d");
	});

	it("goes on after a run that could not get ready", async () => {
		const { events, start } = reporter();
		const failed = start("a", async () => {
			throw new Error("no process");
		});
		const next = start("b");
		await expect(failed).rejects.toThrow("no process");
		await next;
		expect(events).toEqual(["a", "b"]);
	});

	it("goes on after a run that never begins, because another reporter has thrown", async () => {
		const { events, start } = reporter(50);
		await start("a");
		await start("b");
		await start("c");
		expect(events).toEqual(["a", "b", "c"]);
	});

	it.each([
		["ends", (end: () => void) => end()],
		["fails", (_: () => void, fail: () => void) => fail()],
	])("waits as long as the tests run, and goes on when nobody tells that the run %s", async (_, finish) => {
		const { events, vitest, start } = reporter(50);
		await start("a");
		const { promise, resolve, reject } = Promise.withResolvers<void>();
		vitest.running = promise;
		const next = start("b");
		await delay(150);
		expect(events).toEqual(["a"]);
		finish(resolve, () => reject(new Error("The end has failed")));
		await next;
		expect(events).toEqual(["a", "b"]);
	});

	it("waits for a run that begins late", async () => {
		const { order, events, vitest, start } = reporter(100);
		await start("a");
		const next = start("b");
		await delay(50);
		vitest.running = new Promise(() => {});
		await delay(150);
		expect(events).toEqual(["a"]);
		order.end();
		await next;
	});
});
