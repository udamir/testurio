/**
 * Cancels a run while a mock hangs, as the keys of the watch mode do.
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createVitest } from "./package-vitest.mts";

const vitest = await createVitest("test", {
	config: path.join(import.meta.dirname, "vitest.config.ts"),
	watch: false,
	reporters: ["verbose"],
});
const file = process.env.RECORD ?? "";
const timer = setInterval(() => {
	if (!existsSync(file) || !readFileSync(file, "utf8").includes("begin hangs")) return;
	clearInterval(timer);
	vitest.cancelCurrentRun("keyboard-input").catch(console.error);
}, 20);
await vitest.start(["cancel.test.ts"]);
// The run may end without the event, and then this process would never end
clearInterval(timer);
await vitest.close();
