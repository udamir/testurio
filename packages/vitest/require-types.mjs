/**
 * Writes the types for CommonJS projects. `testurio` has types for both module systems, and their classes differ:
 * without this file such a project could not give its scenarios and test cases to scenarioTests().
 */

import { readFileSync, writeFileSync } from "node:fs";

const types = readFileSync("dist/index.d.ts", "utf8");
const written = types.replace(
	/^import (?:type )?(\{[^}]*\}) from ['"](testurio(?:\/[\w-]+)?)['"];$/gm,
	'import type $1 from "$2" with { "resolution-mode": "require" };'
);
// `export ... from`, `import * as` and `import("testurio")` need another form
const left = written.split("\n").find((line) => /['"]testurio['"/](?!.*"resolution-mode")/.test(line));
if (written === types || left) throw new Error(`dist/index.d.ts: unexpected import of testurio: ${left ?? "none"}`);
writeFileSync("dist/require.d.ts", written);
