/**
 * Free TCP ports for tests.
 */

import getPort, { portNumbers } from "get-port";

// Two processes that look for a free port at the same time get the same one. So every test file has a block
// of ports for itself: Vitest runs each file in its own process and numbers those that run at the same time.
// The parent process id keeps other test runs on the same machine away. The range is below the ephemeral
// ports, which outgoing connections take.
const FIRST_PORT = 10_000;
const BLOCK_SIZE = 100;
const BLOCKS_PER_RUN = 40;
const RUNS = 5;
const run = process.ppid % RUNS;
const file = Number(process.env.VITEST_POOL_ID ?? process.pid) % BLOCKS_PER_RUN;
const blockStart = FIRST_PORT + (run * BLOCKS_PER_RUN + file) * BLOCK_SIZE;

/** Returns a port that nothing listens on, a different one on every call. */
export function getFreePort(): Promise<number> {
	return getPort({ port: portNumbers(blockStart, blockStart + BLOCK_SIZE - 1) });
}
