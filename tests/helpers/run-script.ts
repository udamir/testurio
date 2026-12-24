/**
 * Runs a script of tests/fixtures/scripts in a process of its own.
 */

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { build } from "tsup";

const ROOT_DIR = path.resolve(import.meta.dirname, "../..");

export interface ScriptOutput {
	stdout: string;
	stderr: string;
}

/** Ends when the process ends by itself, or fails after `timeout` ms */
export async function runScript(name: string, args: string[], timeout = 20_000): Promise<ScriptOutput> {
	const outDir = await mkdtemp(path.join(import.meta.dirname, ".temp-script-"));
	try {
		await build({
			entry: [path.join(ROOT_DIR, `tests/fixtures/scripts/${name}.ts`)],
			config: false,
			outDir,
			format: "esm",
			silent: true,
			external: ["kafkajs"],
			noExternal: [/^@?testurio/],
			esbuildOptions: (options) => {
				options.alias = {
					"testurio/internal": path.join(ROOT_DIR, "packages/core/src/internal.ts"),
					testurio: path.join(ROOT_DIR, "packages/core/src"),
					"@testurio/adapter-kafka": path.join(ROOT_DIR, "packages/adapter-kafka/src"),
				};
			},
		});
		return await promisify(execFile)(process.execPath, [path.join(outDir, `${name}.mjs`), ...args], { timeout });
	} finally {
		await rm(outDir, { recursive: true, force: true });
	}
}
