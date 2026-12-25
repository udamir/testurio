/** Writes README.md from the recorded results. With --check it only compares, and fails when they differ. */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readBudgets } from "./lib/budgets.ts";
import { renderReadme } from "./lib/readme.ts";
import { BENCH_DIR, RESULTS_DIR, readResults } from "./lib/results.ts";

const file = join(BENCH_DIR, "README.md");
const text = renderReadme(readResults(RESULTS_DIR), readBudgets());

if (!process.argv.includes("--check")) {
	writeFileSync(file, text);
	console.log(`written to ${file}`);
} else if (!existsSync(file) || readFileSync(file, "utf8") !== text) {
	console.error(`${file} does not match the results. Run "pnpm report" in the same folder.`);
	process.exitCode = 1;
}
