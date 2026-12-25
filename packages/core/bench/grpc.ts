/** gRPC: start of servers and clients, unary calls */

import { runBench } from "./lib/runner.ts";

await runBench("grpc", [
	{ id: "start", worker: "grpc-worker.ts", short: true },
	...[1, 10, 100, 1000].map((concurrency) => ({
		id: `unary, ${concurrency} at a time`,
		worker: "grpc-worker.ts",
		args: { concurrency, total: concurrency === 1 ? 5000 : 20_000 },
	})),
]);
