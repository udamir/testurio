/** Memory, hooks and connections that stay after repeated scenarios */

import { PROTOCOLS } from "./lib/pairs.ts";
import { type Cell, runBench } from "./lib/runner.ts";

const cell = (protocol: string, scenarios: number, cases: number): Cell => ({
	id: `${protocol}, ${scenarios} scenarios x${cases}`,
	worker: "leak-worker.ts",
	args: { protocol, scenarios, cases },
	short: cases === 1,
});

await runBench("leak", [
	...PROTOCOLS.map((protocol) => cell(protocol, 500, 1)),
	cell("http", 100, 10),
	cell("http", 100, 100),
]);
