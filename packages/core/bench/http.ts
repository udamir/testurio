/** HTTP client and server: connections, requests per second, and large bodies */

import { type Cell, runBench } from "./lib/runner.ts";

const cell = (method: string, size: number, connections: number, total: number): Cell => ({
	id: `${method} ${size} B, ${connections} connections`,
	worker: "http-worker.ts",
	args: { method, size, connections, total },
});

await runBench("http", [
	{
		id: "200 parallel, limit 4",
		worker: "sockets-worker.ts",
		args: { requests: 200, maxConnections: 4 },
		short: true,
	},
	cell("GET", 1000, 1, 8000),
	cell("GET", 1000, 10, 20_000),
	cell("GET", 1000, 100, 30_000),
	cell("GET", 1000, 1000, 30_000),
	cell("POST", 1000, 10, 5000),
	cell("POST", 100_000, 10, 1000),
	cell("POST", 10_000_000, 2, 20),
]);
