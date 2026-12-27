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

export interface ScriptOptions {
	/** Default 20 000 */
	timeout?: number;
	/** Options of Node itself */
	nodeArgs?: string[];
	/** Directory in packages/ whose dependencies the script loads as they are */
	fromPackage?: string;
}

/** Ends when the process ends by itself, or fails after `timeout` ms */
export async function runScript(
	name: string,
	args: string[],
	{ timeout = 20_000, nodeArgs = [], fromPackage }: ScriptOptions = {}
): Promise<ScriptOutput> {
	const parentDir = fromPackage ? path.join(ROOT_DIR, "packages", fromPackage, "node_modules") : import.meta.dirname;
	const outDir = await mkdtemp(path.join(parentDir, ".temp-script-"));
	try {
		await build({
			entry: [path.join(ROOT_DIR, `tests/fixtures/scripts/${name}.ts`)],
			config: false,
			outDir,
			format: "esm",
			silent: true,
			external: ["kafkajs", /^@grpc\//],
			noExternal: [/^@?testurio/, "ws"],
			// ws is CommonJS and loads modules of Node
			banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
			esbuildOptions: (options) => {
				options.alias = {
					"testurio/internal": path.join(ROOT_DIR, "packages/core/src/internal.ts"),
					testurio: path.join(ROOT_DIR, "packages/core/src"),
					"@testurio/adapter-kafka": path.join(ROOT_DIR, "packages/adapter-kafka/src"),
					"@testurio/protocol-grpc": path.join(ROOT_DIR, "packages/protocol-grpc/src"),
					"@testurio/protocol-tcp": path.join(ROOT_DIR, "packages/protocol-tcp/src"),
					"@testurio/protocol-ws": path.join(ROOT_DIR, "packages/protocol-ws/src"),
				};
			},
		});
		return await promisify(execFile)(process.execPath, [...nodeArgs, path.join(outDir, `${name}.mjs`), ...args], {
			timeout,
		});
	} finally {
		await rm(outDir, { recursive: true, force: true });
	}
}
