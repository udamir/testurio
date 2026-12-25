/**
 * Compares results with budget.json. It only reports: an exceeded budget does not fail. It fails when a
 * process of a benchmark ended with an error, because then the benchmark itself is broken.
 *
 * With --baseline it takes the rates of the results as the new baselines.
 */

import { writeFileSync } from "node:fs";
import { BUDGET_FILE, checkBudgets, limitText, readBudgets, type Verdict, withBaselines } from "./lib/budgets.ts";
import { formatValue, OUTPUT_DIR, readResults } from "./lib/results.ts";

const budgets = readBudgets();
const results = readResults(OUTPUT_DIR);

function describe({ budget, status, value, error }: Verdict): string {
	const measured = value === undefined ? "" : `: ${formatValue(value)} ${budget.unit}, ${limitText(budget)}`;
	return `${status.padEnd(13)} ${budget.title}${measured}${error ? `: ${error}` : ""}`;
}

/** Shown on the page of a GitHub run. What depends on the machine is a notice only. */
function annotate(verdict: Verdict): void {
	const isExact = !["time", "rate"].includes(verdict.budget.kind);
	const level = verdict.status === "failed" || isExact ? "warning" : "notice";
	console.log(`::${level} title=Performance budget::${describe(verdict).replaceAll("\n", " ")}`);
}

if (process.argv.includes("--baseline")) {
	writeFileSync(BUDGET_FILE, `${JSON.stringify(withBaselines(results, budgets), null, "\t")}\n`);
	console.log(`written to ${BUDGET_FILE}. Run "pnpm report" next.`);
} else {
	const verdicts = checkBudgets(results, budgets);
	for (const verdict of verdicts) console.log(describe(verdict));

	const breaches = verdicts.filter(({ status }) => status === "exceeded" || status === "failed");
	const measured = verdicts.filter(({ status }) => status !== "not measured").length;
	console.log(`\nBudgets: ${measured} of ${verdicts.length} measured, ${breaches.length} exceeded or failed`);
	if (Object.values(results).some(({ environment }) => environment.load === "high")) {
		console.log("The load of the machine was high, times and rates are not reliable.");
	}
	if (process.env.GITHUB_ACTIONS) breaches.forEach(annotate);
	if (breaches.some(({ status }) => status === "failed")) process.exitCode = 1;
}
