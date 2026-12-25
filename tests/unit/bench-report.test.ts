/**
 * Budgets and report of the benchmarks in packages/core/bench, without running one.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	type Budget,
	checkBudgets,
	limitOf,
	readBudgets,
	type Status,
	withBaselines,
} from "../../packages/core/bench/lib/budgets";
import { renderReadme } from "../../packages/core/bench/lib/readme";
import {
	BENCH_DIR,
	type BenchName,
	type BenchResult,
	RESULTS_DIR,
	readResults,
	type Sample,
} from "../../packages/core/bench/lib/results";

const CPU = "Test CPU";

function resultOf(bench: BenchName, cells: Record<string, Sample[]>): BenchResult {
	return {
		bench,
		environment: {
			date: "2026-01-01T00:00:00Z",
			node: "v24.0.0",
			platform: "test",
			cpu: CPU,
			cores: 4,
			memoryGb: 8,
			loadStart: [0.5, 0.5, 0.5],
			loadEnd: [3, 1, 1],
			load: "high",
		},
		versions: { testurio: "1.0.0" },
		config: { rounds: 3, short: false },
		cells: Object.entries(cells).map(([id, samples]) => ({ id, samples })),
	};
}

const samples = (...values: number[]): Sample[] => values.map((ms) => ({ metrics: { ms } }));
const budget = (options: Partial<Budget>): Budget => ({
	title: "Budget",
	bench: "http",
	cell: "a",
	metric: "ms",
	kind: "time",
	unit: "ms",
	...options,
});

describe("recorded benchmarks", () => {
	it("README.md is what the results and the budgets give", () => {
		const text = readFileSync(join(BENCH_DIR, "README.md"), "utf8");
		expect(text, 'run "pnpm report" in packages/core/bench').toBe(
			renderReadme(readResults(RESULTS_DIR), readBudgets())
		);
	});

	it("results come from the full pass", () => {
		for (const result of Object.values(readResults(RESULTS_DIR))) expect(result.config.short).toBe(false);
	});
});

describe("budgets", () => {
	it.each([
		["T-PRF-01", "scenario", "empty", 10],
		["T-PRF-02", "scenario", "exit", 100],
		["T-PRF-03", "scenario", "sequential x1000", 400],
		["T-PRF-03", "scenario", "parallel x4000", 2000],
		["T-PRF-04", "http", "200 parallel", 4],
		["T-PRF-05", "restart", "100 restarts", 0],
		["T-PRF-06", "streams", "grpc 100 B x100000", 15],
		["T-PRF-07", "streams", "tcp delimiter 40000000 B", 6],
		["T-PRF-07", "streams", "tcp length 40000000 B", 6],
		["T-PRF-08", "hooks", "path, 1000 hooks", 10],
		["T-PRF-08", "hooks", "template, 1000 hooks", 10],
		["T-PRF-08", "hooks", "message, 1000 hooks", 10],
		["T-PRF-09", "hooks", "ws, 100 cases x40 steps", 400],
		["T-PRF-10", "leak", "http", 5],
		["T-PRF-10", "leak", "ws", 5],
		["T-PRF-10", "leak", "tcp", 5],
		["T-PRF-10", "leak", "grpc-unary", 5],
		["T-PRF-10", "leak", "grpc-stream", 5],
		["T-PRF-12", "grpc", "start", 5],
		["T-PRF-13", "streams", "tcp without delimiter", 20],
		["T-PRF-14", "scenario", "stop x10", 20],
		["T-PRF-15", "startup", "import core", 50],
		["T-PRF-16", "hooks", "assert()", 5],
	])("%s: %s, %s is limited to %d", (_, bench, cell, max) => {
		const [first] = readBudgets().filter((entry) => entry.bench === bench && entry.cell.startsWith(cell));
		expect(first?.max).toBe(max);
	});

	it("T-PRF-11: WebSocket streams keep 90 % of the recorded rate", () => {
		const streams = readBudgets().filter(({ baseline }) => baseline !== undefined);
		expect(streams.map(({ cell }) => cell)).toEqual(["ws 1000 B x50000", "ws 100000 B x500"]);
		expect(limitOf(budget({ baseline: 1000 }))).toBe(900);
	});

	it.each<[string, Partial<Budget>, Record<string, Sample[]>, Status, number | undefined]>([
		["the limit itself", { max: 10 }, { a: samples(10, 10, 10) }, "ok", 10],
		["a breach", { max: 10 }, { a: samples(11, 9, 12) }, "exceeded", 11],
		["one slow round", { max: 10 }, { a: samples(1, 99, 2) }, "ok", 2],
		["a count that is wrong once", { max: 0, kind: "count" }, { a: samples(0, 1, 0) }, "exceeded", 1],
		["a ratio", { max: 6, relativeTo: "b" }, { a: samples(70), b: samples(10) }, "exceeded", 7],
		["a ratio with one cell", { max: 6, relativeTo: "b" }, { a: samples(70) }, "not measured", undefined],
		["no such cell", { max: 6 }, { b: samples(1) }, "not measured", undefined],
		["no such metric", { max: 6, metric: "us" }, { a: samples(1) }, "failed", undefined],
		["a process that ended", { max: 6 }, { a: [...samples(1), { error: "exit code 1" }] }, "failed", undefined],
		["a lower rate", { baseline: 100, cpu: CPU }, { a: samples(89) }, "exceeded", 89],
		["nearly the same rate", { baseline: 100, cpu: CPU }, { a: samples(90) }, "ok", 90],
		["a rate of another machine", { baseline: 100, cpu: "Other" }, { a: samples(1) }, "other machine", 1],
	])("%s", (_, options, cells, status, value) => {
		const [verdict] = checkBudgets({ http: resultOf("http", cells) }, [budget(options)]);
		expect([verdict.status, verdict.value]).toEqual([status, value]);
	});

	it("nothing is measured without results", () => {
		const verdicts = checkBudgets({}, readBudgets());
		expect(new Set(verdicts.map(({ status }) => status))).toEqual(new Set(["not measured"]));
	});

	it("takes measured rates as baselines and leaves the other budgets alone", () => {
		const budgets = [budget({ baseline: 100, cpu: "Other" }), budget({ max: 1 }), budget({ baseline: 1, cell: "b" })];
		const [rate, ...others] = withBaselines({ http: resultOf("http", { a: samples(150.4) }) }, budgets);
		expect(rate).toEqual({ ...budgets[0], baseline: 150, cpu: CPU });
		expect(others).toEqual(budgets.slice(1));
	});
});

describe("report", () => {
	it("says that nothing is recorded", () => {
		const text = renderReadme({}, [budget({ max: 1 })]);
		expect(text).toContain("No results are recorded yet.");
		expect(text).toContain("| Budget | at most 1 ms |  | **not measured** |");
	});

	it("shows medians, breaches, failed processes and a high load, always with the same text", () => {
		const cells = { a: samples(3, 1500, 2000), b: [{ error: "exit code 1" }] };
		const results = { http: resultOf("http", cells) };
		const text = renderReadme(results, [budget({ max: 10 })]);
		expect(text).toContain("| Budget | at most 10 ms | 1,500 | **exceeded** |");
		expect(text).toContain("| a | 1,500 |");
		expect(text).toContain("| b (**1 of 1 failed**) |");
		expect(text).toContain("**High load: do not use these numbers.**");
		expect(renderReadme(results, [budget({ max: 10 })])).toBe(text);
	});
});
