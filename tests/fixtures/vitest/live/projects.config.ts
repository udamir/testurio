/** The same file in two projects at the same time */

import { defineConfig, mergeConfig } from "vitest/config";
import base from "../vitest.config";

const include = ["live/equal-names-1.test.ts"];

export default mergeConfig(
	base,
	defineConfig({
		test: { projects: ["one", "two"].map((name) => ({ extends: true, test: { name, include } })) },
	})
);
