/** Many scenarios with the same components and protocol object: what stays in memory after each */

import { TestScenario } from "testurio";
import { createPair, httpCase, httpPair, type ProtocolName } from "./pairs.ts";
import { median } from "./results.ts";
import { assertPassed, emit, heapUsed, openSockets, workerArgs } from "./worker.ts";

const { protocol, scenarios, cases } = workerArgs<{ protocol: ProtocolName; scenarios: number; cases: number }>();

function httpCases() {
	const pair = httpPair();
	const testCases = () => Array.from({ length: cases }, (_, id) => httpCase(pair, id));
	return { components: pair.components, testCases };
}

function exchanges() {
	const { components, exchange } = createPair(protocol);
	return { components, testCases: () => [exchange] };
}

const { components, testCases } = protocol === "http" ? httpCases() : exchanges();
const times: number[] = [];
async function run(count: number): Promise<void> {
	for (let i = 0; i < count; i++) {
		const start = performance.now();
		assertPassed(await new TestScenario({ name: "repeated", components }).run(testCases()));
		times.push(performance.now() - start);
	}
}

// The first ones fill caches and compile code
const warmUp = Math.floor(scenarios / 4);
await run(warmUp);
const before = await heapUsed();
await run(scenarios - warmUp);
const growth = (await heapUsed()) - before;
emit({
	msPerScenario: median(times),
	growthKb: growth / 1024 / (scenarios - warmUp),
	hooksLeft: components.reduce((count, component) => count + component.getAllHooks().length, 0),
	socketsLeft: openSockets(),
});
process.exit();
