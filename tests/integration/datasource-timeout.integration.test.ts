/**
 * Polling of a data source ends with its step.
 */

import { DataSource, scenario, TimeoutError, testCase } from "testurio";
import { describe, expect, it } from "vitest";
import { errorOf, expectCleanEnd } from "../helpers/clean-end";
import { createFakeAdapter } from "../mocks/fakeDSAdapter";

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe("exec() with retry() and timeout()", () => {
	it("T-DS-01: fails at the timeout with the number of attempts and never calls again", async () => {
		const db = new DataSource("db", { adapter: createFakeAdapter() });
		let calls = 0;

		const result = await scenario({ name: "s", components: [db] }).run(
			testCase("t", (test) => {
				test
					.use(db)
					.exec("find order", async () => {
						calls++;
						return { ready: false };
					})
					.retry((order) => !order.ready, { interval: 20 })
					.timeout(100);
			})
		);
		const atTimeout = calls;
		await wait(1000);

		const [step] = result.testCases[0].steps;
		expect(result.testCases[0].failure).toMatchObject({
			code: "ERR_STEP_TIMEOUT",
			error: { details: { component: "db", description: "find order", timeout: 100 } },
		});
		expect(result.testCases[0].failure?.error).toBeInstanceOf(TimeoutError);
		expect(errorOf(result)).toMatch(
			/^Step timeout after 100ms: DataSource "db" exec\("find order"\) \(\d+ attempts?, last result: \{ "ready": false \}\)\./
		);
		expect(errorOf(result)).toContain(`(${atTimeout} attempt`);
		expect(step.duration).toBeGreaterThanOrEqual(95);
		expect(step.duration).toBeLessThan(400);
		expect(calls).toBe(atTimeout);
		expectCleanEnd(db);
	});

	it("T-DS-01: tells the last error when every attempt has failed", async () => {
		const db = new DataSource("db", { adapter: createFakeAdapter() });

		const result = await scenario({ name: "s", components: [db] }).run(
			testCase("t", (test) => {
				test
					.use(db)
					.exec(async (): Promise<number> => {
						throw new Error("no such table");
					})
					.retry((n) => n === 0, { interval: 20 })
					.timeout(60);
			})
		);

		expect(errorOf(result)).toMatch(/exec\("exec"\) \(\d+ attempts?, last error: no such table\)\./);
	});

	it("T-DS-01: the end of the test case ends the polling as well", async () => {
		const db = new DataSource("db", { adapter: createFakeAdapter() });
		let calls = 0;

		const result = await scenario({ name: "s", components: [db], timeout: 100 }).run(
			testCase("t", (test) => {
				test
					.use(db)
					.exec("poll", async () => ++calls)
					.retry(() => true, { interval: 10, timeout: 5000 });
			})
		);
		const atTimeout = calls;
		await wait(300);

		expect(result.testCases[0].failure?.code).toBe("ERR_TEST_TIMEOUT");
		expect(calls).toBe(atTimeout);
	});
});
