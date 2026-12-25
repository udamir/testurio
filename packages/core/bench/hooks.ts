/** Hooks: choice among many of them, WebSocket steps on one server, and the declaration of assert() */

import { type Cell, runBench } from "./lib/runner.ts";

const messages = (cases: number, groups: number, short = false): Cell => ({
	id: `ws, ${cases} cases x${groups * 4} steps`,
	worker: "messages-worker.ts",
	args: { cases, groups },
	short,
});

await runBench("hooks", [
	...["path", "template", "message"].flatMap((kind) =>
		[10, 1000, 10_000].map((count) => ({
			id: `${kind}, ${count} hooks`,
			worker: "hooks-worker.ts",
			args: { kind, count },
			short: count === 1000,
		}))
	),
	messages(100, 10, true),
	messages(1, 10),
	messages(1, 1000),
	messages(1, 4000),
	{ id: "assert()", worker: "assert-worker.ts", args: { count: 10_000 }, short: true },
]);
