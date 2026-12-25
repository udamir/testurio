/** Do scenarios pass when their server starts again and again on the same port? */

import { runBench } from "../lib/runner.ts";

await runBench("restart", [
	{
		id: "100 restarts in 6 processes",
		worker: "restart-worker.ts",
		args: { restarts: 100, processes: 6 },
		short: true,
	},
]);
