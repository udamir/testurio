/** Files that share one process for their kept components, beside files that do not */

import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config";

export default mergeConfig(
	base,
	defineConfig({
		test: {
			fileParallelism: false,
			projects: [
				{ extends: true, test: { name: "shared", include: ["kept/[abc].test.ts"], isolate: false } },
				{ extends: true, test: { name: "alone", include: ["basic.test.ts"] } },
			],
		},
	})
);
