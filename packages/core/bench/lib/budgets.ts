/**
 * Limits of budget.json, compared with results.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BENCH_DIR, type BenchName, formatValue, median, type Results, valuesOf } from "./results.ts";

export const BUDGET_FILE = join(BENCH_DIR, "budget.json");

export interface Budget {
	title: string;
	bench: BenchName;
	cell: string;
	metric: string;
	/** Times and rates depend on the machine and its load, the others hardly do */
	kind: "count" | "ratio" | "memory" | "time" | "rate";
	unit: string;
	/** Compare with this cell instead of an absolute number */
	relativeTo?: string;
	/** Largest value that is within the budget */
	max?: number;
	/** Instead of `max`: a recorded rate, of which 10 % may be lost ... */
	baseline?: number;
	/** ... on the same machine */
	cpu?: string;
}

/**
 * - `failed`: a process of the benchmark ended with an error, so there is no valid number
 * - `not measured`: no result, or one without this cell
 * - `other machine`: the baseline is from another one
 */
export type Status = "ok" | "exceeded" | "failed" | "not measured" | "other machine";

export interface Verdict {
	budget: Budget;
	status: Status;
	value?: number;
	/** Text of the first error */
	error?: string;
}

const KEPT_SHARE = 0.9;

export function readBudgets(): Budget[] {
	return JSON.parse(readFileSync(BUDGET_FILE, "utf8"));
}

export function limitOf({ max, baseline = 0 }: Budget): number {
	return max ?? baseline * KEPT_SHARE;
}

export function limitText(budget: Budget): string {
	return `at ${budget.max === undefined ? "least" : "most"} ${formatValue(limitOf(budget))} ${budget.unit}`;
}

function measuredValue(results: Results, budget: Budget, cellId: string): Pick<Verdict, "value" | "error"> {
	const cell = results[budget.bench]?.cells.find(({ id }) => id === cellId);
	if (!cell) return {};
	const error = cell.samples.find((sample) => sample.error !== undefined)?.error;
	if (error !== undefined) return { error };
	const values = valuesOf(cell, budget.metric);
	if (values.length === 0) return { error: `no metric ${budget.metric}` };
	// One failure in any round is one too many, but one slow round says nothing
	return { value: budget.kind === "count" ? Math.max(...values) : median(values) };
}

function check(results: Results, budget: Budget): Verdict {
	const { value, error } = measuredValue(results, budget, budget.cell);
	const other = budget.relativeTo === undefined ? { value: 1 } : measuredValue(results, budget, budget.relativeTo);
	if (error ?? other.error) return { budget, status: "failed", error: error ?? other.error };
	if (value === undefined || other.value === undefined) return { budget, status: "not measured" };

	const compared = value / other.value;
	if (budget.max !== undefined) return { budget, value: compared, status: compared <= budget.max ? "ok" : "exceeded" };
	if (results[budget.bench]?.environment.cpu !== budget.cpu)
		return { budget, value: compared, status: "other machine" };
	return { budget, value: compared, status: compared >= limitOf(budget) ? "ok" : "exceeded" };
}

export function checkBudgets(results: Results, budgets: readonly Budget[]): Verdict[] {
	return budgets.map((budget) => check(results, budget));
}

/** Budgets whose baseline is the rate in these results */
export function withBaselines(results: Results, budgets: readonly Budget[]): Budget[] {
	return budgets.map((budget) => {
		const { value } = measuredValue(results, budget, budget.cell);
		if (budget.baseline === undefined || value === undefined) return budget;
		return { ...budget, baseline: Math.round(value), cpu: results[budget.bench]?.environment.cpu };
	});
}
