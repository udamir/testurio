/** Scenarios one after another on one port, in several processes at once */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import getPort, { portNumbers } from "get-port";
import { TestScenario } from "testurio";
import { httpCase, httpPair } from "./pairs.ts";
import { emit, firstError, workerArgs } from "./worker.ts";

type Args = { restarts: number; processes: number; port?: number };
const { restarts, processes, port } = workerArgs<Args>();

/** Below the range from which the system takes the ports of outgoing connections */
const PORTS = portNumbers(20_000, 29_999);

async function countFailures(port: number): Promise<number> {
	const pair = httpPair(port);
	let failed = 0;
	for (let i = 0; i < restarts; i++) {
		const scenario = new TestScenario({ name: "restart", components: pair.components });
		const result = await scenario.run(Array.from({ length: 10 }, (_, id) => httpCase(pair, id)));
		if (result.passed) continue;
		if (failed++ === 0) console.error(firstError(result));
	}
	return failed;
}

async function inOwnProcess(port: number): Promise<number> {
	const args = [import.meta.filename, JSON.stringify({ restarts, port })];
	const { stdout } = await promisify(execFile)(process.execPath, args);
	return Number(stdout);
}

if (port === undefined) {
	const ports: number[] = [];
	for (let i = 0; i < processes; i++) ports.push(await getPort({ port: PORTS }));
	const failures = await Promise.all(ports.map(inOwnProcess));
	emit({ failedScenarios: failures.reduce((sum, count) => sum + count, 0) });
} else {
	process.stdout.write(String(await countFailures(port)));
}
