/** Another reporter beside the one of testurio */

import { defineConfig, mergeConfig } from "vitest/config";
import type { Reporter } from "vitest/node";
import base from "../vitest.config";
import CompanyReporter from "./company-reporter";

/** It replaces `process.stdout.write` too, and collects the text in the same way as Vitest */
const collecting: Reporter = {
	onInit() {
		const { stdout } = process;
		const original = stdout.write.bind(stdout);
		const texts: string[] = [];
		const flush = () => {
			for (const text of texts.splice(0)) original(text);
		};
		stdout.write = (text: string | Uint8Array) => texts.push(`${text}`) > 0;
		setInterval(flush, 20).unref();
		process.on("exit", flush);
	},
};

const own = "@testurio/vitest/reporter";

const REPORTERS: Record<string, Array<Reporter | string>> = {
	after: [own, new CompanyReporter()],
	before: [new CompanyReporter(), own],
	path: [own, "./live/company-reporter.ts"],
	collecting: [own, collecting],
	"collecting before": [collecting, own],
};

export default mergeConfig(base, defineConfig({ test: { reporters: REPORTERS[process.env.OTHER ?? ""] } }));
