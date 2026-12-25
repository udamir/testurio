/** Messages over TCP, WebSocket and gRPC: many small ones, few large ones, and round trips */

import { type Cell, runBench } from "./lib/runner.ts";

const SIZES = [
	[100, 10_000],
	[100, 100_000],
	[1000, 50_000],
	[100_000, 500],
	[1_000_000, 20],
	[10_000_000, 1],
	[40_000_000, 1],
];
/** gRPC takes messages up to 4 MB; 40 MB are there for the framing of TCP */
const LARGEST = { "tcp delimiter": 40_000_000, "tcp length": 40_000_000, ws: 10_000_000, grpc: 1_000_000 };

/** Cells of the ratios in budget.json */
const isInRatio = (name: string, size: number) =>
	name === "grpc" ? size === 100 : name.startsWith("tcp") && size >= 10_000_000;

const streams: Cell[] = Object.entries(LARGEST).flatMap(([name, largest]) =>
	SIZES.filter(([size]) => size <= largest).map(([size, total]) => ({
		id: `${name} ${size} B x${total}`,
		worker: "stream-worker.ts",
		args: { name, size, total },
		short: isInRatio(name, size),
	}))
);
const roundTrips: Cell[] = [1, 10, 100, 1000].map((connections) => ({
	id: `ws round trip, ${connections} connections`,
	worker: "echo-worker.ts",
	args: { connections, total: connections === 1 ? 20_000 : 50_000 },
}));

await runBench("streams", [
	...streams,
	...roundTrips,
	{
		id: "tcp without delimiter",
		worker: "endless-worker.ts",
		args: { size: 100 * 2 ** 20, maxLength: 2 ** 20 },
		short: true,
	},
]);
