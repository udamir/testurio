import type { Environment } from "vitest/runtime";

export default {
	name: "own",
	viteEnvironment: "ssr",
	setup: () => ({ teardown: () => {} }),
} satisfies Environment;
