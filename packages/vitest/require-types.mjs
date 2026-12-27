/**
 * Writes the types for CommonJS projects. `testurio` has types for both module systems, and their classes differ:
 * without this file such a project could not give its scenarios and test cases to scenarioTests().
 */

import { readFileSync, writeFileSync } from "node:fs";

const FILES = {
	"dist/index.d.ts": "dist/require.d.ts",
	"dist/reporter.d.ts": "dist/reporter.require.d.ts",
	"dist/run.d.ts": "dist/run.require.d.ts",
};

for (const [source, target] of Object.entries(FILES)) {
	const types = readFileSync(source, "utf8");
	const written = types.replace(
		/^import (?:type )?(\{[^}]*\}) from ['"](testurio(?:\/[\w-]+)?)['"];$/gm,
		'import type $1 from "$2" with { "resolution-mode": "require" };'
	);
	// `export ... from`, `import * as` and `import("testurio")` need another form
	const left = written.split("\n").find((line) => /['"]testurio['"/](?!.*"resolution-mode")/.test(line));
	if (written === types || left) throw new Error(`${source}: unexpected import of testurio: ${left ?? "none"}`);
	writeFileSync(target, written);
}
