/** The variable HANGS names what is slow in the main process */

import { setTimeout as delay } from "node:timers/promises";
import { mergeConfig } from "vitest/config";
import { record } from "../record";
import base from "../vitest.config";

const reporter = {
	async onTestRunStart(): Promise<void> {
		if (process.env.HANGS !== "reporter") return;
		record("reporter");
		await delay(1000);
	},
};

export default async () => {
	if (process.env.HANGS === "config") {
		record("config");
		await delay(20_000);
	}
	return mergeConfig(base, {
		root: `${import.meta.dirname}/..`,
		test: { reporters: [reporter], globalSetup: `${import.meta.dirname}/slow-setup.ts`, teardownTimeout: 1500 },
	});
};
