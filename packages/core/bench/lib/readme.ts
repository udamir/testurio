/**
 * Text of README.md, made of nothing but the results and the budgets: the same input gives the same bytes.
 */

import { type Budget, checkBudgets, limitText, type Verdict } from "./budgets.ts";
import {
	BENCHES,
	type BenchName,
	type BenchResult,
	type CellResult,
	type Environment,
	formatValue,
	median,
	type Results,
	valuesOf,
} from "./results.ts";

const TITLES: Record<BenchName, string> = {
	startup: "Import in a new process",
	scenario: "Scenarios",
	http: "HTTP",
	streams: "Streams",
	grpc: "gRPC",
	hooks: "Hooks and steps",
	leak: "Repeated scenarios",
	restart: "Restarts on one port",
};

/** Names of the metrics in the tables */
const METRICS: Record<string, string> = {
	ms: "Time, ms",
	firstMs: "First, ms",
	exitMs: "Exit, ms",
	importMs: "Import, ms",
	memoryMb: "Memory, MB",
	usPerStep: "Per step, µs",
	cpuMs: "CPU, ms",
	cpuUs: "CPU per message, µs",
	serverCpuUs: "Server CPU per message, µs",
	perSecond: "Per second",
	p50Ms: "p50, ms",
	p99Ms: "p99, ms",
	sockets: "Connections",
	failedCases: "Failed test cases",
	failedScenarios: "Failed scenarios",
	growthMb: "Memory growth, MB",
	sentMb: "Sent, MB",
	openConnections: "Open connections",
	serverMs: "Server, ms",
	clientMs: "Client, ms",
	secondClientMs: "Second client, ms",
	registerUs: "Registration, µs",
	matchUs: "Choice, µs",
	clearUs: "Removal, µs",
	declareUs: "Declaration, µs",
	formattedStacks: "Formatted stacks",
	msPerScenario: "Per scenario, ms",
	growthKb: "Memory growth per scenario, KB",
	hooksLeft: "Hooks left",
	socketsLeft: "Connections left",
};

const INTRO = `<!-- Generated from results/ and budget.json. Do not edit; run "pnpm report" -->

# Benchmarks

Each number is the median of new processes, one per round. Client and server run on 127.0.0.1.

Build the packages with \`pnpm build\` first, then run in this folder:

| Command | What it does |
|---|---|
| \`pnpm bench\` | Records all results, writes this file and checks the budgets. For an idle machine only |
| \`pnpm bench:short\` | Runs the short cells and checks their budgets. Writes to \`temp/bench\`, not to \`results\` |
| \`pnpm bench:<name>\` | Records one benchmark |
| \`pnpm budget\` | Checks the recorded results |
| \`pnpm budget --baseline\` | Takes the recorded rates as the new baselines |
| \`pnpm report\` | Writes this file from the recorded results |
| \`pnpm report:check\` | Fails when this file does not match the results |

\`BENCH_ROUNDS\` changes the number of rounds (3). \`BENCH_RESULTS\` names another folder for the results.`;

function table(head: readonly string[], rows: ReadonlyArray<readonly string[]>): string {
	const line = (cells: readonly string[]) => `| ${cells.join(" | ")} |`;
	const separator = head.map((_, i) => (i === 0 ? "---" : "---:"));
	return [line(head), `|${separator.join("|")}|`, ...rows.map(line)].join("\n");
}

function budgetRow({ budget, status, value }: Verdict): string[] {
	const measured = value === undefined ? "" : formatValue(value);
	return [budget.title, limitText(budget), measured, status === "ok" ? status : `**${status}**`];
}

function budgetSection(results: Results, budgets: readonly Budget[]): string {
	const text = "A budget that is exceeded is reported and stops nothing. Counts are the worst of all rounds.";
	const rows = checkBudgets(results, budgets).map(budgetRow);
	return `## Budgets\n\n${text}\n\n${table(["Budget", "Limit", "Measured", "Status"], rows)}`;
}

function environmentText({ config, environment }: BenchResult): string {
	const { date, node, platform, cpu, cores, memoryGb, loadStart, loadEnd, load }: Environment = environment;
	const loads = `load ${loadStart[0]} at the start and ${loadEnd[0]} at the end`;
	const warning = load === "high" ? " **High load: do not use these numbers.**" : "";
	return `${date}, Node ${node}, ${platform}, ${cpu}, ${cores} cores, ${memoryGb} GB, rounds: ${config.rounds}, ${loads}.${warning}`;
}

function cellRow(cell: CellResult, metrics: readonly string[]): string[] {
	const failed = cell.samples.filter(({ error }) => error !== undefined).length;
	const name = failed ? `${cell.id} (**${failed} of ${cell.samples.length} failed**)` : cell.id;
	const values = metrics.map((metric) => valuesOf(cell, metric));
	return [name, ...values.map((list) => (list.length ? formatValue(median(list)) : ""))];
}

/** Cells with the same metrics share a table */
function cellTables(cells: readonly CellResult[]): string {
	const groups = Map.groupBy(cells, ({ samples }) => {
		return Object.keys(samples.find(({ metrics }) => metrics)?.metrics ?? {}).join();
	});
	return [...groups]
		.map(([key, group]) => {
			const metrics = key.split(",").filter(Boolean);
			const names = metrics.map((metric) => METRICS[metric] ?? metric);
			return table(
				["Cell", ...names],
				group.map((cell) => cellRow(cell, metrics))
			);
		})
		.join("\n\n");
}

export function renderReadme(results: Results, budgets: readonly Budget[]): string {
	const recorded = BENCHES.flatMap((name) => results[name] ?? []);
	const sections = recorded.map((result) => {
		return `## ${TITLES[result.bench]}\n\n${environmentText(result)}\n\n${cellTables(result.cells)}`;
	});
	const versions = Object.entries(recorded[0]?.versions ?? {}).map(([name, version]) => `${name} ${version}`);
	const status = recorded.length ? `Measured: ${versions.join(", ")}.` : "No results are recorded yet.";
	return `${[INTRO, status, budgetSection(results, budgets), ...sections].join("\n\n")}\n`;
}
