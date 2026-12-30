/**
 * Cancels a run while a mock hangs, as the keys of the watch mode do. FILE, EVENT and REPORTER choose another
 * file, the event after which it is cancelled, and the reporter.
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createVitest } from "./package-vitest.mts";

const { RECORD: file = "", FILE = "cancel.test.ts", EVENT = "begin hangs", REPORTER = "verbose" } = process.env;

const vitest = await createVitest("test", {
	config: path.join(import.meta.dirname, "vitest.config.ts"),
	watch: false,
	reporters: [REPORTER],
});
const timer = setInterval(() => {
	if (!existsSync(file) || !readFileSync(file, "utf8").includes(EVENT)) return;
	clearInterval(timer);
	vitest.cancelCurrentRun("keyboard-input").catch(console.error);
}, 20);
await vitest.start([FILE]);
// The run may end without the event, and then this process would never end
clearInterval(timer);
await vitest.close();
