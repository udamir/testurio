/**
 * Runs scenarios with a database in a process of its own, to see whether it ends by itself.
 */

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { build } from "tsup";
import type { DataSourceRunInput, DataSourceRunOutput } from "../fixtures/scripts/datasource-run";

const ROOT_DIR = path.resolve(import.meta.dirname, "../..");

/** Optional packages of the MongoDB driver */
const OPTIONAL = [
	"@aws-sdk/credential-providers",
	"@mongodb-js/zstd",
	"gcp-metadata",
	"kerberos",
	"mongodb-client-encryption",
	"pg-native",
	"snappy",
	"socks",
];

export interface DataSourceScript {
	run(input: DataSourceRunInput): Promise<DataSourceRunOutput>;
	remove(): Promise<void>;
}

export async function buildDataSourceScript(): Promise<DataSourceScript> {
	const outDir = await mkdtemp(path.join(ROOT_DIR, "tests/integration/.temp-exit-"));
	const source = (name: string) => path.join(ROOT_DIR, "packages", name, "src");
	await build({
		entry: [path.join(ROOT_DIR, "tests/fixtures/scripts/datasource-run.ts")],
		config: false,
		outDir,
		format: "cjs",
		outExtension: () => ({ js: ".cjs" }),
		silent: true,
		noExternal: [new RegExp(`^(?!(?:${OPTIONAL.join("|")})$)`)],
		external: OPTIONAL,
		esbuildOptions: (options) => {
			options.logLevel = "error";
			options.alias = {
				"testurio/internal": path.join(source("core"), "internal.ts"),
				testurio: source("core"),
				"@testurio/adapter-pg": source("adapter-pg"),
				"@testurio/adapter-mongo": source("adapter-mongo"),
				"@testurio/adapter-clickhouse": source("adapter-clickhouse"),
			};
		},
	});
	return {
		async run(input) {
			const args = [path.join(outDir, "datasource-run.cjs"), JSON.stringify(input)];
			// The time limit is far above what a test allows, so that it reports the time and not a killed process
			const { stdout } = await promisify(execFile)(process.execPath, args, { timeout: 20_000 });
			return JSON.parse(stdout.trim().split("\n").at(-1) ?? "");
		},
		remove: () => rm(outDir, { recursive: true, force: true }),
	};
}
