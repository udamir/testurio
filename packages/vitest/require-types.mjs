/**
 * Writes the types for CommonJS projects. `testurio` has types for both module systems, and their classes differ:
 * without this file such a project could not give its scenarios and test cases to scenarioTests().
 */

import { readFileSync, writeFileSync } from "node:fs";

const types = readFileSync("dist/index.d.ts", "utf8");
const written = types.replace(
	/^import (\{[^}]*\}) from ['"]testurio['"];$/m,
	'import type $1 from "testurio" with { "resolution-mode": "require" };'
);
if (written === types) throw new Error("dist/index.d.ts has no import of testurio");
writeFileSync("dist/require.d.ts", written);
