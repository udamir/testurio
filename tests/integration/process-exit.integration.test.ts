/**
 * Nothing of a run may keep the process alive.
 */

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { build } from "tsup";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getFreePort } from "../helpers/free-port";

const ROOT_DIR = path.resolve(import.meta.dirname, "../..");
let outDir: string;

beforeAll(async () => {
	outDir = await mkdtemp(path.join(import.meta.dirname, ".temp-exit-"));
	await build({
		entry: [path.join(ROOT_DIR, "tests/fixtures/scripts/exit-lag.ts")],
		config: false,
		outDir,
		format: "esm",
		silent: true,
		noExternal: ["testurio"],
		esbuildOptions: (options) => {
			options.alias = { testurio: path.join(ROOT_DIR, "packages/core/src") };
		},
	});
});

afterAll(() => rm(outDir, { recursive: true, force: true }));

describe("The process of a finished run", () => {
	it("T-SCN-10: ends by itself within 100 ms", async () => {
		const script = path.join(outDir, "exit-lag.mjs");
		const port = String(await getFreePort());

		const { stdout } = await promisify(execFile)(process.execPath, [script, port], { timeout: 10_000 });

		const { passed, error, lag } = JSON.parse(stdout);
		expect(passed, error).toBe(true);
		expect(lag).toBeLessThan(100);
	});
});
