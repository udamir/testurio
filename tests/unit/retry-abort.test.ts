/**
 * The end of a retry loop: limit, abort, and what it leaves behind.
 */

import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { RetryTimeoutError } from "testurio";
import { normalizeRetryPolicy, runWithRetry } from "testurio/internal";
import { describe, expect, it, vi } from "vitest";

const forever = (interval: number, timeout = 5000) => normalizeRetryPolicy<unknown>(() => true, { timeout, interval });
const timers = () => process.getActiveResourcesInfo().filter((name) => name === "Timeout").length;
/** A garbage collection now. Without it nobody knows whether one ran during the test. */
function collectGarbage(): void {
	setFlagsFromString("--expose-gc");
	runInNewContext("gc")();
}
const immediate = () => new Promise((resolve) => setImmediate(resolve));

describe("runWithRetry", () => {
	it("T-HOK-24: an abort before the start runs no attempt", async () => {
		const attempt = vi.fn(async () => 1);
		const reason = new Error("over");
		await expect(runWithRetry(forever(10), attempt, "op", { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
		expect(attempt).not.toHaveBeenCalled();
	});

	it("T-HOK-24: an abort during a sleep ends it at once and leaves no timer", async () => {
		const before = timers();
		const attempt = vi.fn(async () => 1);
		const controller = new AbortController();
		const reason = new Error("over");
		const running = runWithRetry(forever(50), attempt, "op", { signal: controller.signal });
		await immediate();
		expect(timers()).toBe(before + 2);
		controller.abort(reason);

		await expect(running).rejects.toBe(reason);
		expect(timers()).toBe(before);
		await new Promise((resolve) => setTimeout(resolve, 120));
		expect(attempt).toHaveBeenCalledTimes(1);
	});

	it("T-HOK-24: an abort during an attempt ends it at once and reaches the attempt", async () => {
		const before = timers();
		const controller = new AbortController();
		const reason = new Error("over");
		let given: AbortSignal | undefined;
		const attempt = (signal: AbortSignal) => {
			given = signal;
			return new Promise<never>(() => {});
		};
		const running = runWithRetry(forever(0), attempt, "op", { signal: controller.signal });
		await immediate();
		controller.abort(reason);

		await expect(running).rejects.toBe(reason);
		expect(given?.aborted).toBe(true);
		expect(given?.reason).toBe(reason);
		expect(timers()).toBe(before);
	});

	it("T-HOK-25: interval 0 lets timers run", async () => {
		let hasTimerRun = false;
		setTimeout(() => {
			hasTimerRun = true;
		}, 1);
		// A loop that lets no timer run never ends by its limit. Counted, because a busy machine changes every time.
		let attempts = 0;
		const attempt = async () => {
			if (++attempts > 1_000_000) throw new Error("no timer has run");
		};
		const policy = normalizeRetryPolicy<unknown>(() => true, { timeout: 20, interval: 0, retryOnError: false });
		await expect(runWithRetry(policy, attempt, "op")).rejects.toMatchObject({ code: "ERR_RETRY_TIMEOUT" });
		expect(hasTimerRun).toBe(true);
	});

	it("T-HOK-26: a hanging attempt ends at the limit", async () => {
		const start = performance.now();
		let given: AbortSignal | undefined;
		const attempt = (signal: AbortSignal) => {
			given = signal;
			return new Promise<never>(() => {});
		};

		await expect(runWithRetry(forever(10, 100), attempt, "op")).rejects.toMatchObject({
			code: "ERR_RETRY_TIMEOUT",
			attempts: 1,
		});
		expect(performance.now() - start).toBeLessThan(400);
		expect(given?.aborted).toBe(true);
	});

	it("T-HOK-26: a successful end does not abort the signal of the attempt", async () => {
		let given: AbortSignal | undefined;
		await runWithRetry(
			normalizeRetryPolicy<unknown>(() => false),
			async (signal) => {
				given = signal;
			},
			"op"
		);
		expect(given?.aborted).toBe(false);
	});

	it("T-HOK-27: keeps only the last result and the last error", async () => {
		const released: WeakRef<object>[] = [];
		const controller = new AbortController();
		let attempts = 0;
		const attempt = async () => {
			attempts++;
			const result = { attempts };
			if (attempts <= 100) released.push(new WeakRef(result));
			if (attempts === 100_000) controller.abort();
			if (attempts % 2) throw Object.assign(new Error("not ready"), { result });
			return result;
		};
		await runWithRetry(forever(0, 60_000), attempt, "op", { signal: controller.signal }).catch(() => {});
		expect(attempts).toBe(100_000);
		// A WeakRef keeps its object until the current turn of the event loop ends
		await immediate();
		collectGarbage();
		// A list of all results would keep the first ones alive until here
		expect(released.filter((ref) => ref.deref())).toHaveLength(0);

		const error = new RetryTimeoutError(100_000, 5000, { attempts }, new Error("not ready"), "op");
		expect(error).toMatchObject({ attempts: 100_000, lastResult: { attempts }, code: "ERR_RETRY_TIMEOUT" });
		expect(Object.values(error.details)).toHaveLength(5);
	});
});
