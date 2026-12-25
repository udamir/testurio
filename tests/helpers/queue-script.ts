/**
 * Runs scenarios with RabbitMQ and Redis in a process of its own, to see whether it ends by itself.
 */

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { build } from "tsup";
import type { QueueRunInput, QueueRunOutput } from "../fixtures/scripts/queue-run";

const ROOT_DIR = path.resolve(import.meta.dirname, "../..");

export interface QueueScript {
	/** `stderr` is what the drivers print there */
	run(input: QueueRunInput): Promise<QueueRunOutput & { stderr: string }>;
	remove(): Promise<void>;
}

export async function buildQueueScript(): Promise<QueueScript> {
	const outDir = await mkdtemp(path.join(ROOT_DIR, "tests/integration/.temp-exit-"));
	const source = (name: string) => path.join(ROOT_DIR, "packages", name, "src");
	await build({
		entry: [path.join(ROOT_DIR, "tests/fixtures/scripts/queue-run.ts")],
		config: false,
		outDir,
		format: "cjs",
		outExtension: () => ({ js: ".cjs" }),
		silent: true,
		noExternal: [/.*/],
		esbuildOptions: (options) => {
			options.logLevel = "error";
			options.alias = {
				"testurio/internal": path.join(source("core"), "internal.ts"),
				testurio: source("core"),
				"@testurio/adapter-rabbitmq": source("adapter-rabbitmq"),
				"@testurio/adapter-redis": source("adapter-redis"),
			};
		},
	});
	return {
		async run(input) {
			const args = [path.join(outDir, "queue-run.cjs"), JSON.stringify(input)];
			// The time limit is far above what a test allows, so that it reports the time and not a killed process
			const { stdout, stderr } = await promisify(execFile)(process.execPath, args, { timeout: 20_000 });
			return { ...JSON.parse(stdout.trim().split("\n").at(-1) ?? ""), stderr };
		},
		remove: () => rm(outDir, { recursive: true, force: true }),
	};
}
