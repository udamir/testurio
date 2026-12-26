/**
 * For tests that need no Docker containers, for example on Windows:
 * vitest run --config tests/no-containers.config.ts tests/integration/vitest-
 */

import path from "node:path";
import { defineConfig } from "vitest/config";
import base from "../vitest.config";

export default defineConfig({
	...base,
	root: path.resolve(import.meta.dirname, ".."),
	test: { ...base.test, globalSetup: [] },
});
