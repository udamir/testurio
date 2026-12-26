/** Files with a kept component beside files that mock modules, without any setting for them */

import { defineConfig, mergeConfig } from "vitest/config";
import base from "../../vitest.config";

const isolate = process.env.ISOLATE ? process.env.ISOLATE === "1" : undefined;

export default mergeConfig(
	base,
	defineConfig({
		root: `${import.meta.dirname}/../..`,
		test: {
			projects: [
				{ extends: true, test: { name: "e2e", include: ["kept/[abc].test.ts"], isolate } },
				{ extends: true, test: { name: "unit", include: ["command/isolated/*.test.ts"] } },
				...(process.env.THIRD_PROJECT
					? [
							{
								extends: true as const,
								test: {
									name: "fast",
									include: ["command/one-port/*.test.ts"],
									// Without the key, as Vitest looks for it
									...(process.env.THIRD_PROJECT === "1" ? { fileParallelism: true, maxWorkers: 3 } : {}),
								},
							},
						]
					: []),
			],
		},
	})
);
