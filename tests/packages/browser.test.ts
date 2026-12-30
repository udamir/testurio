/**
 * T-11: @testurio/browser from its archive names the line of each call of a chain. Needs a browser.
 */

import { execFile } from "node:child_process";
import { cpSync, globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, expect, it } from "vitest";
import { LAUNCH } from "../helpers/browser-site";
import { checkBuilt, cleanEnv } from "../helpers/run-vitest";

const run = promisify(execFile);
const ROOT = path.resolve(import.meta.dirname, "../..");
const DIR = path.join(ROOT, "temp", `browser-package-${process.pid}`);
const FILE = "browser-chain.mjs";
afterAll(() => rmSync(DIR, { recursive: true, force: true }));

it("T-11: each call of a chain over several lines has its own line", { timeout: 180_000 }, async () => {
	checkBuilt(["core", "browser"]);
	mkdirSync(DIR, { recursive: true });
	for (const name of ["testurio", "@testurio/browser"]) {
		await run("pnpm", ["--filter", name, "pack", "--pack-destination", DIR], { cwd: ROOT });
	}
	const archives = globSync("*.tgz", { cwd: DIR });
	const [core, browser] = [/^testurio-\d/, /^testurio-browser-/].map((name) =>
		archives.find((file) => name.test(file))
	);
	const { devDependencies } = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
	const { playwright } = devDependencies;
	const dependencies = { "@testurio/browser": `file:${browser}`, testurio: `file:${core}`, playwright };
	writeFileSync(path.join(DIR, "package.json"), JSON.stringify({ name: "chain", private: true, dependencies }));
	await run("pnpm", ["install", "--ignore-workspace", "--ignore-scripts", "--prefer-offline"], { cwd: DIR });
	cpSync(path.join(ROOT, "tests/fixtures/packages", FILE), path.join(DIR, FILE));

	const env = { ...cleanEnv(), LAUNCH: JSON.stringify(LAUNCH) };
	const { stdout } = await run(process.execPath, [FILE], { cwd: DIR, env });

	const text = readFileSync(path.join(DIR, FILE), "utf8").split("\n");
	const shown = JSON.parse(stdout).map((line: string) => text[Number(line) - 1]?.trim());
	expect(shown).toEqual([
		'.fill(element(0), "a")',
		".click(element(1))",
		".expect(element(2))",
		".innerText(element(3));",
	]);
});
