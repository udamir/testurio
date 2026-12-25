/**
 * Free TCP ports for tests. No two tests get the same one, also not in different processes.
 */

import { once } from "node:events";
import { createServer } from "node:net";
import getPort, { portNumbers } from "get-port";

// A port that is free now can be taken before the test uses it. So every process has blocks of ports for
// itself: it listens on the first port of a block until it ends, and the system allows that only once. The
// range is below the ephemeral ports, which outgoing connections take.
const FIRST_PORT = 10_000;
const BLOCK_SIZE = 100;
const BLOCK_COUNT = 200;

/** Vitest gives every test file of a run its own number, so each one starts with another block */
let nextBlock = Number(process.env.VITEST_WORKER_ID ?? process.pid);
let nextPort = 1;
let lastPort = 0;
let last: Promise<unknown> = Promise.resolve();

/** Returns a port that nothing listens on, a different one on every call. */
export function getFreePort(): Promise<number> {
	// To check a port, get-port listens on it for a moment, also on those that it has returned before. A server
	// that starts there at that time fails. So the calls take turns and do not look at a returned port again.
	const port = last.then(takePort);
	last = port.catch(() => {});
	return port;
}

async function takePort(): Promise<number> {
	while (true) {
		if (nextPort > lastPort) await claimBlock();
		const port = await getPort({ port: portNumbers(nextPort, lastPort) });
		const isOfBlock = port >= nextPort && port <= lastPort;
		nextPort = isOfBlock ? port + 1 : lastPort + 1;
		if (isOfBlock) return port;
	}
}

async function claimBlock(): Promise<void> {
	for (let i = 0; i < BLOCK_COUNT; i++) {
		const firstPort = FIRST_PORT + (nextBlock++ % BLOCK_COUNT) * BLOCK_SIZE;
		if (!(await holdPort(firstPort))) continue;
		nextPort = firstPort + 1;
		lastPort = firstPort + BLOCK_SIZE - 1;
		return;
	}
	throw new Error(`All ${BLOCK_COUNT} blocks of ports are in use`);
}

/** Listens until the process ends, without keeping it alive */
async function holdPort(port: number): Promise<boolean> {
	const server = createServer().unref();
	try {
		await once(server.listen(port, "127.0.0.1"), "listening");
		return true;
	} catch {
		return false;
	}
}
