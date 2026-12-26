/** Vitest ends its workers with SIGTERM, and then Node writes no coverage by itself. */

import { takeCoverage } from "node:v8";

process.once("SIGTERM", () => {
	takeCoverage();
	process.exit();
});
