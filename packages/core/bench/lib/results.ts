/**
 * Recorded results: their form, where they are, and the numbers taken from them.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const BENCH_DIR = resolve(import.meta.dirname, "..");
/** Recorded numbers. Only a full pass on an idle machine belongs here. */
export const RESULTS_DIR = join(BENCH_DIR, "results");

/** Run only the cells marked as short */
export const isShort = process.env.BENCH_SHORT === "1";
/** A short run never replaces recorded numbers. BENCH_RESULTS names another folder, for a trial of the full pass. */
export const OUTPUT_DIR = resolve(
	process.env.BENCH_RESULTS || (isShort ? join(BENCH_DIR, "../../../temp/bench") : RESULTS_DIR)
);

/** Names of the result files, in the order of the report */
export const BENCHES = ["startup", "scenario", "http", "streams", "grpc", "hooks", "leak", "restart"] as const;
export type BenchName = (typeof BENCHES)[number];

export interface Environment {
	date: string;
	node: string;
	platform: string;
	cpu: string;
	cores: number;
	memoryGb: number;
	/** Load averages of 1, 5 and 15 minutes */
	loadStart: number[];
	loadEnd: number[];
	/** "high": the load of one minute was above a quarter of the cores */
	load: "normal" | "high";
}

export type Metrics = Record<string, number>;

/** What one process measured, or why it could not */
export interface Sample {
	metrics?: Metrics;
	error?: string;
}

export interface CellResult {
	id: string;
	samples: Sample[];
}

export interface BenchResult {
	bench: BenchName;
	environment: Environment;
	versions: Record<string, string>;
	config: { rounds: number; short: boolean };
	cells: CellResult[];
}

export type Results = Partial<Record<BenchName, BenchResult>>;

export function readResults(dir: string): Results {
	const results: Results = {};
	for (const name of BENCHES) {
		const file = join(dir, `${name}.json`);
		if (existsSync(file)) results[name] = JSON.parse(readFileSync(file, "utf8"));
	}
	return results;
}

/** Returns the path of the file */
export function writeResult(dir: string, result: BenchResult): string {
	const file = join(dir, `${result.bench}.json`);
	mkdirSync(dir, { recursive: true });
	writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
	return file;
}

/** Values of a metric, one for each process that measured it */
export function valuesOf(cell: CellResult, metric: string): number[] {
	return cell.samples.flatMap(({ metrics }) => metrics?.[metric] ?? []);
}

export function median(values: readonly number[]): number {
	const sorted = values.toSorted((a, b) => a - b);
	const middle = sorted.length >> 1;
	return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** 1234567 is 1,234,567; small numbers keep three digits */
export function formatValue(value: number): string {
	if (Math.abs(value) >= 100) return String(Math.round(value)).replace(/\B(?=(\d{3})+$)/g, ",");
	return String(Number(value.toPrecision(3)));
}
