/**
 * What the live view costs. It takes a minute and needs a quiet computer, so it runs only with LIVE_COST=1.
 */

import { expect, it } from "vitest";
import { TerminalRun } from "../helpers/run-in-terminal";

const ROUNDS = 5;
const VIEWS = ["live", "plain"] as const;

/** The time that Vitest tells (ms) */
function durationOf(run: TerminalRun): number {
	const [, value, unit] = /Duration +([\d.]+)(ms|s)/.exec(run.text()) ?? [];
	return Number(value) * (unit === "s" ? 1000 : 1);
}

function median(times: number[]): number {
	return times.toSorted((one, two) => one - two)[Math.floor(times.length / 2)];
}

it.runIf(process.env.LIVE_COST)(
	"T-123: 1000 test cases of 10 steps, live and plain",
	{ timeout: 300_000 },
	async () => {
		const times: Record<(typeof VIEWS)[number], number[]> = { live: [], plain: [] };
		for (let round = 0; round < ROUNDS; round++) {
			for (const view of round % 2 ? VIEWS.toReversed() : VIEWS) {
				const reporters = [`./live/${view}-reporter.ts`];
				const run = await new TerminalRun(["live/many"], { reporters, env: { TESTURIO_DIST: "1" } }).end();
				expect(run.exitCode).toBe(0);
				times[view].push(durationOf(run));
			}
		}
		const [live, plain] = [median(times.live), median(times.plain)];
		console.log(`live ${live} ms, plain ${plain} ms, ${((live / plain - 1) * 100).toFixed(1)} %`, times);
		expect(live).toBeLessThanOrEqual(plain * 1.05);
	}
);
