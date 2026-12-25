/** Whole scenarios through the public API */

import { DataSource, HttpProtocol, Server, TestScenario, testCase } from "testurio";
import { createPair, httpCase, httpPair, type ProtocolName } from "./pairs.ts";
import { median } from "./results.ts";
import { ANY_PORT, assertPassed, cpuSince, emit, firstError, noDatabase, workerArgs } from "./worker.ts";

type Args = { count: number; protocol: ProtocolName };

const now = () => performance.now();
const empty = testCase("empty", () => {});

async function emptyScenarios({ count }: Args): Promise<void> {
	const times: number[] = [];
	for (let i = 0; i < count; i++) {
		const { components } = httpPair();
		const start = now();
		assertPassed(await new TestScenario({ name: "empty", components }).run(empty));
		times.push(now() - start);
	}
	emit({ ms: median(times), firstMs: times[0] });
}

async function noOpSteps({ count }: Args): Promise<void> {
	const source = new DataSource("source", { adapter: noDatabase });
	const steps = testCase("steps", (test) => {
		for (let i = 0; i < count; i++) {
			const read = test.use(source).exec("read", async () => i);
			read.assert((value) => value === i);
		}
	});
	const start = now();
	assertPassed(await new TestScenario({ name: "steps", components: [source] }).run(steps));
	const ms = now() - start;
	emit({ ms, usPerStep: (ms * 1000) / count });
}

/** Requests in one test case, or each in its own */
async function requests(kind: "one case" | "sequential" | "parallel", { count }: Args): Promise<void> {
	const pair = httpPair();
	const scenario = new TestScenario({ name: kind, components: pair.components });
	const cases =
		kind === "one case" ? [httpCase(pair, 0, count)] : Array.from({ length: count }, (_, id) => httpCase(pair, id));
	const [start, cpu] = [now(), process.cpuUsage()];
	const result = kind === "parallel" ? await scenario.run(...cases) : await scenario.run(cases);
	emit({ ms: now() - start, cpuMs: cpuSince(cpu) / 1000, failedCases: result.failedTests });
	if (!result.passed) console.error(firstError(result));
}

/** From the beginning of the stop phase to the end of run() */
async function stopServers({ count }: Args): Promise<void> {
	const components = Array.from({ length: count }, (_, i) => {
		return new Server(`server ${i}`, { protocol: new HttpProtocol(), listenAddress: ANY_PORT });
	});
	let start = 0;
	const scenario = new TestScenario({ name: "stop", components }).stop(() => {
		start = now();
	});
	assertPassed(await scenario.run(empty));
	emit({ ms: now() - start });
}

/** The runner measures how long this process lives on */
async function exit({ protocol }: Args): Promise<void> {
	const { components, exchange } = createPair(protocol);
	assertPassed(await new TestScenario({ name: "exit", components }).run(exchange));
	emit({});
}

const KINDS = {
	empty: emptyScenarios,
	"no-op steps": noOpSteps,
	"one case": (args: Args) => requests("one case", args),
	sequential: (args: Args) => requests("sequential", args),
	parallel: (args: Args) => requests("parallel", args),
	stop: stopServers,
	exit,
};
const { kind, ...args } = workerArgs<Args & { kind: keyof typeof KINDS }>();
await KINDS[kind](args);
