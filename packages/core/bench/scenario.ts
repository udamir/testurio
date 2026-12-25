/** Cost of whole scenarios: start and stop, steps, test cases, and the end of the process */

import { PROTOCOLS } from "./lib/pairs.ts";
import { type Cell, runBench } from "./lib/runner.ts";

const cell = (kind: string, count: number, short = false): Cell => ({
	id: `${kind} x${count}`,
	worker: "scenario-worker.ts",
	args: { kind, count },
	short,
});

await runBench("scenario", [
	cell("empty", 200, true),
	cell("stop", 10, true),
	...PROTOCOLS.map((protocol) => ({
		id: `exit ${protocol}`,
		worker: "scenario-worker.ts",
		args: { kind: "exit", protocol },
		short: true,
		measureExit: true,
	})),
	...[100, 1000, 10_000].map((count) => cell("no-op steps", count)),
	...[10, 100, 1000].map((count) => cell("one case", count)),
	...[100, 1000].map((count) => cell("sequential", count, count === 1000)),
	...[100, 1000, 4000].map((count) => cell("parallel", count, count === 4000)),
]);
