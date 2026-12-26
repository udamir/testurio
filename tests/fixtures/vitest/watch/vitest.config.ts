/** For tests/terminal/watch.test.ts, which works with a copy */

import { appendFileSync } from "node:fs";
import path from "node:path";
import { defineConfig, mergeConfig } from "vitest/config";
import base from "../vitest.config";

// Not the one of the library signal-exit, which does nothing when there are others
const handlers = process.listeners("SIGINT").filter((handler) => !String(handler).includes("signal_exit"));
const event = `handlers ${handlers.length}`;
appendFileSync(process.env.RECORD ?? "", `${JSON.stringify({ event, pid: process.pid })}\n`);

export default mergeConfig(
	base,
	defineConfig({
		root: import.meta.dirname,
		// The events of the system can come seconds late, also those of the copied files
		server: { watch: { usePolling: true, interval: 50 } },
		test: { fsModuleCachePath: path.join(import.meta.dirname, "cache") },
	})
);
