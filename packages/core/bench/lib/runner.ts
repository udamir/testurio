/**
 * Runs the cells of a benchmark: a new process for each, all of them once per round, the order reversed
 * every round. The environment and every sample are written to the results.
 *
 * BENCH_ROUNDS changes the number of rounds, BENCH_SHORT=1 runs the short cells only.
 */

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { cpus, loadavg, totalmem } from "node:os";
import { join } from "node:path";
import { readBudgets } from "./budgets.ts";
import {
	BENCH_DIR,
	type BenchName,
	type BenchResult,
	type CellResult,
	type Environment,
	formatValue,
	isShort,
	median,
	OUTPUT_DIR,
	type Sample,
	valuesOf,
	writeResult,
} from "./results.ts";
import { MARK } from "./worker.ts";

export interface Cell {
	id: string;
	/** File in lib/ */
	worker: string;
	args?: Record<string, unknown>;
	/** Also run in the short pass. Default false */
	short?: boolean;
	/** Add `exitMs`: how long the process lives on after its result. Default false */
	measureExit?: boolean;
}

const ROUNDS = 3;
/** Limit in ms for one process */
const TIMEOUT = 180_000;
const PACKAGES = ["testurio", "@testurio/protocol-grpc", "@testurio/protocol-tcp", "@testurio/protocol-ws"];

const rounded = (value: number) => Math.round(value * 1000) / 1000;
const currentLoad = () => loadavg().map((value) => Math.round(value * 100) / 100);

function numberOfRounds(): number {
	const { BENCH_ROUNDS } = process.env;
	if (!BENCH_ROUNDS) return ROUNDS;
	const rounds = Number(BENCH_ROUNDS);
	if (!Number.isInteger(rounds) || rounds < 1)
		throw new Error(`BENCH_ROUNDS: "${BENCH_ROUNDS}" is no whole number above 0`);
	return rounds;
}

function runCell({ worker, args = {}, measureExit }: Cell): Promise<Sample> {
	return new Promise((resolve) => {
		const file = join(BENCH_DIR, "lib", worker);
		const child = spawn(process.execPath, ["--expose-gc", file, JSON.stringify(args)], {
			stdio: ["ignore", "pipe", "pipe"],
			timeout: TIMEOUT,
			killSignal: "SIGKILL",
		});
		let output = "";
		let errors = "";
		let markedAt = 0;
		let exitMs = 0;
		child.stdout.on("data", (data) => {
			output += data;
			if (!markedAt && output.includes(MARK)) markedAt = performance.now();
		});
		child.stderr.on("data", (data) => {
			errors += data;
		});
		child.on("exit", () => {
			exitMs = performance.now() - markedAt;
		});
		child.on("close", (code, signal) => {
			const line = output.split("\n").find((text) => text.startsWith(MARK));
			if (code !== 0 || !line) {
				const reason = signal ? `ended by ${signal}` : `exit code ${code}`;
				resolve({ error: `${reason}: ${errors.trim().slice(0, 500)}` });
				return;
			}
			const measured: Record<string, number> = JSON.parse(line.slice(MARK.length));
			if (measureExit) measured.exitMs = exitMs;
			resolve({ metrics: Object.fromEntries(Object.entries(measured).map(([key, value]) => [key, rounded(value)])) });
		});
	});
}

function versions(): Record<string, string> {
	const read = (name: string) => {
		const dir = join(BENCH_DIR, "node_modules", name);
		if (!existsSync(join(dir, "dist"))) throw new Error(`${name} is not built. Run "pnpm build" first.`);
		return JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version;
	};
	return Object.fromEntries(PACKAGES.map((name) => [name, read(name)]));
}

function environment(date: Date, loadStart: number[]): Environment {
	const loadEnd = currentLoad();
	const cores = cpus().length;
	return {
		date: `${date.toISOString().slice(0, 19)}Z`,
		node: process.version,
		platform: `${process.platform}-${process.arch}`,
		cpu: cpus()[0]?.model ?? "unknown",
		cores,
		memoryGb: Math.round(totalmem() / 2 ** 30),
		loadStart,
		loadEnd,
		load: Math.max(loadStart[0], loadEnd[0]) > cores / 4 ? "high" : "normal",
	};
}

function printCell(cell: CellResult): void {
	const { id, samples } = cell;
	const metrics = Object.keys(samples.find(({ metrics }) => metrics)?.metrics ?? {});
	const texts = metrics.map((metric) => `${metric} ${formatValue(median(valuesOf(cell, metric)))}`);
	const errors = samples.flatMap(({ error }) => error ?? []);
	if (errors.length) texts.push(`FAILED ${errors.length} of ${samples.length}, ${errors[0]}`);
	console.log(`  ${id}: ${texts.join(", ")}`);
}

/** A budget for a cell that was renamed or removed would never be checked */
function checkBudgetCells(bench: BenchName, cells: readonly Cell[]): void {
	const ids = new Set(cells.map(({ id }) => id));
	for (const { bench: owner, cell, relativeTo = cell } of readBudgets()) {
		if (owner !== bench) continue;
		const unknown = [cell, relativeTo].find((id) => !ids.has(id));
		if (unknown !== undefined) throw new Error(`budget.json: ${bench} has no cell "${unknown}"`);
	}
}

export async function runBench(bench: BenchName, allCells: readonly Cell[]): Promise<void> {
	checkBudgetCells(bench, allCells);
	const cells = isShort ? allCells.filter(({ short }) => short) : allCells;
	const rounds = numberOfRounds();
	const measured = versions();
	const [date, loadStart] = [new Date(), currentLoad()];
	const results: CellResult[] = cells.map(({ id }) => ({ id, samples: [] }));

	for (let round = 0; round < rounds; round++) {
		const order = [...cells.keys()];
		if (round % 2) order.reverse();
		for (const index of order) results[index].samples.push(await runCell(cells[index]));
	}

	const env = environment(date, loadStart);
	console.log(`\n${bench}: rounds ${rounds}, load ${loadStart[0]} to ${env.loadEnd[0]} (${env.load})`);
	results.forEach(printCell);
	const config = { rounds, short: isShort };
	const result: BenchResult = { bench, environment: env, versions: measured, config, cells: results };
	console.log(`  written to ${writeResult(OUTPUT_DIR, result)}`);
}
