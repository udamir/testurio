/**
 * The script that writes the types of @testurio/vitest for CommonJS projects.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = path.resolve("packages/vitest/require-types.mjs");
const mode = 'with { "resolution-mode": "require" }';

describe("require-types.mjs", () => {
	let folder: string;
	beforeEach(() => {
		mkdirSync("temp", { recursive: true });
		folder = mkdtempSync(path.resolve("temp/require-types-"));
		mkdirSync(path.join(folder, "dist"));
	});
	afterEach(() => rmSync(folder, { recursive: true, force: true }));

	const write = (types: string, reporterTypes = types) => {
		writeFileSync(path.join(folder, "dist/index.d.ts"), types);
		writeFileSync(path.join(folder, "dist/reporter.d.ts"), reporterTypes);
		writeFileSync(path.join(folder, "dist/run.d.ts"), types);
		const { status, stderr } = spawnSync(process.execPath, [SCRIPT], { cwd: folder, encoding: "utf8" });
		return { status, stderr, types: () => readFileSync(path.join(folder, "dist/require.d.ts"), "utf8") };
	};

	it("gives every import of testurio the types for CommonJS", () => {
		const result = write(
			"import { TestCase } from 'testurio';\nimport { Step } from \"testurio/internal\";\nimport { Suite } from 'vitest';\nexport {};\n"
		);
		expect(result.stderr).toBe("");
		expect(result.types()).toBe(
			`import type { TestCase } from "testurio" ${mode};\nimport type { Step } from "testurio/internal" ${mode};\nimport { Suite } from 'vitest';\nexport {};\n`
		);
	});

	it("does the same for the types of the reporter and of the command", () => {
		const types = "import { TestReporter } from 'testurio';\n";
		expect(write(types).status).toBe(0);
		for (const name of ["reporter", "run"]) {
			expect(readFileSync(path.join(folder, `dist/${name}.require.d.ts`), "utf8")).toBe(
				`import type { TestReporter } from "testurio" ${mode};\n`
			);
		}
		expect(write(types, "import 'vitest/node';\n").stderr).toContain("dist/reporter.d.ts");
	});

	it.each([
		["export { TestCase } from 'testurio';\nimport { Step } from 'testurio';\n"],
		["import { Step } from 'testurio';\nimport * as all from 'testurio';\n"],
		["import { Step } from 'testurio';\ntype A = import('testurio').TestCase;\n"],
		["import 'vitest';\n"],
	])("fails when it does not know an import: %j", (types) => {
		const { status, stderr } = write(types);
		expect(status).toBe(1);
		expect(stderr).toContain("testurio");
	});
});
