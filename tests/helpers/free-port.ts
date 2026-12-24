/**
 * Free TCP ports for tests.
 */

import getPort, { portNumbers } from "get-port";

// Vitest runs every test file in its own process. A block of ports chosen by the process id keeps
// the files, and other test runs on the same machine, away from each other between the check and the
// use of a port. The range is below the ephemeral ports, which outgoing connections take.
const FIRST_PORT = 10_000;
const BLOCK_SIZE = 200;
const BLOCK_COUNT = 100;
const blockStart = FIRST_PORT + (process.pid % BLOCK_COUNT) * BLOCK_SIZE;

/** Returns a port that nothing listens on, a different one on every call. */
export function getFreePort(): Promise<number> {
	return getPort({ port: portNumbers(blockStart, blockStart + BLOCK_SIZE - 1) });
}
