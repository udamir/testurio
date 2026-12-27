/**
 * Watch mode with time to start a second run while the first one gets ready. The variable FILES names the files,
 * because the key for all tests forgets those of the command line.
 */

import { setTimeout as delay } from "node:timers/promises";
import type { TestReporter } from "testurio";
import { defineConfig, mergeConfig } from "vitest/config";
import type { Reporter } from "vitest/node";
import { record } from "../record";
import base from "./watch.config";

let runs = 0;
const { FILES = "", START_FAILS } = process.env;

const slow: Reporter = {
	async onTestRunStart() {
		runs++;
		record(`run ${runs} gets ready`);
		if (START_FAILS && runs === 1) throw new Error("Nobody can be reached");
		if (runs === 1) await delay(1000);
	},
	onTestRunEnd: () => record("run ends"),
};

const own: TestReporter = {
	name: "own",
	onStart: ({ name }) => record(`report ${name}`),
	onComplete: ({ name }) => record(`end of report ${name}`),
};

export default mergeConfig(
	base,
	defineConfig({
		test: { include: [FILES], reporters: [["@testurio/vitest/reporter", { reporters: [own] }], slow] },
	})
);
