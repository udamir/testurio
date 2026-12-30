/**
 * T-06 to T-08: right and wrong uses of @testurio/browser, with every supported TypeScript and with the oldest and the
 * newest Playwright.
 */

import { execFile } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it } from "vitest";

const ROOT_DIR = path.resolve(import.meta.dirname, "../..");
/** Below temp/ of the repository, which git ignores */
const WORK_DIR = path.join(ROOT_DIR, "temp", `browser-types-${process.pid}`);

const COMPILERS = { "5.9": "typescript-5", "6.0": "typescript-6", "7.1": "typescript" };
const OLDEST = path.join(ROOT_DIR, "node_modules/playwright-1.64");

beforeAll(() => mkdirSync(WORK_DIR, { recursive: true }));
afterAll(() => rmSync(WORK_DIR, { recursive: true, force: true }));

const runs = Object.entries(COMPILERS).flatMap(([version, folder]) => [
	{ version, folder, playwright: "1.66" },
	{ version, folder, playwright: "1.64" },
]);

it.each(runs)("TypeScript $version, Playwright $playwright", { timeout: 60_000 }, async (run) => {
	const project = path.join(WORK_DIR, `${run.version}-${run.playwright}.json`);
	const source = (name: string) => [path.join(ROOT_DIR, "packages", name)];
	const paths = {
		testurio: source("core/src/index.ts"),
		"testurio/internal": source("core/src/internal.ts"),
		"@testurio/browser": source("browser/src/index.ts"),
		...(run.playwright === "1.64" && {
			playwright: [path.join(OLDEST, "index.d.ts")],
			"playwright/test": [path.join(OLDEST, "test.d.ts")],
		}),
	};
	const files = ["right", "wrong", "playwright"].map((name) => path.join(import.meta.dirname, "browser", `${name}.ts`));
	const compilerOptions = { paths, ignoreDeprecations: undefined };
	writeFileSync(
		project,
		JSON.stringify({ extends: path.join(ROOT_DIR, "tsconfig.json"), compilerOptions, files, include: [] })
	);
	const tsc = path.join(ROOT_DIR, "node_modules", run.folder, "bin/tsc");
	const output = await promisify(execFile)(process.execPath, [tsc, "--project", project, "--pretty", "false"]).then(
		({ stdout }) => stdout,
		({ stdout }) => stdout
	);
	// An unused @ts-expect-error is an error too
	expect(output).toBe("");
});
